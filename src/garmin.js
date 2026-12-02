import { z } from 'zod';
import { AppError } from './errors.js';
import { addDays, calendarDate, madridDate, parse } from './validation.js';

// Live, read-only Garmin data for the personal coach (D033, contract in docs/COACH.md).
// Nothing read here is stored: every call asks Garmin and returns a small whitelisted projection.

// The only host this module ever talks to. It never comes from the input.
const GARMIN_HOST = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1048576; // 1 MiB: a 28-day range or an activity with splits is far smaller
const MAX_TOKEN_BYTES = 8192;
const REFRESH_MARGIN_MS = 3600000; // renew the token when less than one hour remains
const MAX_TOKEN_LIFETIME_MS = 24 * 3600000; // Garmin's tokens last 24 h; a longer `exp` is not trusted
// A token whose `exp` is already past or close (clock skew) is still used for at least 10 minutes,
// so it does not cause a new exchange on every call; a 401 replaces it sooner if Garmin rejects it.
const MIN_TOKEN_USE_MS = 10 * 60000;
const MAX_TREND_DAYS = 28;
const MAX_SPLITS = 20;
const DAY_MS = 86400000;

const invalid = 'invalid_garmin_input';
const daysBetween = (start, end) => (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS;
const ordered = input => !input.start_date || !input.end_date || input.start_date <= input.end_date;

export const garminDayInput = z.object({ date: calendarDate.optional() }).strict();
export const garminTrendInput = z.object({ start_date: calendarDate, end_date: calendarDate }).strict()
  .refine(ordered, 'start_after_end')
  .refine(input => daysBetween(input.start_date, input.end_date) < MAX_TREND_DAYS, 'range_too_long');
export const garminActivityListInput = z.object({
  start_date: calendarDate.optional(),
  end_date: calendarDate.optional(),
  limit: z.number().int().min(1).max(50).optional(),
}).strict().refine(ordered, 'start_after_end');
// Only digits: the id becomes part of the URL path.
export const garminActivityInput = z.object({ activity_id: z.string().regex(/^[0-9]{1,20}$/) }).strict();

// --- Token cache --------------------------------------------------------------------------------
// Lives in the Worker's memory only (never in the database) and is shared by the requests of one
// Worker instance. It remembers which key produced the token, so a renewed key never reuses a token
// obtained with the old one. Only finished values are kept here, never a pending promise: in workerd
// a promise started by a cancelled request may never settle and would block every later request.
let tokenCache = null; // { key, token, expiresAt }

export function resetGarminTokenCache() {
  tokenCache = null;
}

// The token is a JWT; its `exp` claim (seconds) says when it expires. Nothing else is read from it.
// The usable lifetime is kept between MIN_TOKEN_USE_MS (after the refresh margin) and 24 hours.
function tokenExpiry(token, now) {
  let exp = null;
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    exp = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '='))).exp;
  } catch { /* unreadable claim: assume the documented lifetime */ }
  const lifetime = Number.isFinite(exp) ? exp * 1000 - now : MAX_TOKEN_LIFETIME_MS;
  return now + Math.min(MAX_TOKEN_LIFETIME_MS, Math.max(REFRESH_MARGIN_MS + MIN_TOKEN_USE_MS, lifetime));
}

// --- Small helpers for the projection ----------------------------------------------------------
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const object = value => (isObject(value) ? value : {});
const list = value => (Array.isArray(value) ? value : []);
function number(value, decimals = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
const fromMillis = value => (number(value) === null ? null : Math.round(value / 1000));
// Garmin uses negative stress levels (-1, -2) for "not measured". Zero is a real value.
const level = value => (number(value) === null || value < 0 ? null : number(value));
// Short code-like values chosen by Garmin (status, type keys).
const code = value => (typeof value === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(value) ? value : null);
// Text the user typed in Garmin (an activity name): one line, bounded. It is data, never instructions.
// Control characters become spaces; invisible format, private-use and tag characters are removed.
function shortText(value, max = 120) {
  if (typeof value !== 'string') return null;
  const line = Array.from(value.replace(/\p{Cc}/gu, ' ').replace(/[\p{Cf}\p{Co}\u{E0000}-\u{E007F}]/gu, '')
    .replace(/\s+/g, ' ').trim());
  return line.length > max ? `${line.slice(0, max - 1).join('')}…` : line.join('');
}
// Garmin "local" sleep timestamps are epoch milliseconds of the local wall-clock time.
// A value outside the range a Date can hold is null, never an exception.
function localFromMillis(value) {
  if (number(value) === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 19);
}
// Activity start times come as "YYYY-MM-DD HH:MM:SS" in local time.
function localTime(value) {
  const match = typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  return match ? `${match[1]}T${match[2]}` : null;
}
// Seconds per kilometre from metres per second. Only meaningful on foot (running, walking, hiking):
// for a ride or a swim it is null.
const onFoot = type => typeof type === 'string' && /run|walk|hik/.test(type);
const pace = (speed, type) => (!onFoot(type) || number(speed) === null || speed <= 0 ? null : Math.round(1000 / speed));
const average = values => {
  const present = values.filter(value => value !== null);
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
};
// Steps: in the daily summary they are `movement.steps.value`.
const steps = movement => number(object(object(movement).steps).value);

// --- Projections (whitelist: only these fields ever leave the Worker) -----------------------------
function sleepView(raw) {
  const sleep = object(raw);
  if (number(sleep.sleepTimeSeconds) === null) return null;
  const scores = object(sleep.sleepScores);
  return {
    duration_seconds: number(sleep.sleepTimeSeconds),
    deep_seconds: number(sleep.deepSleepSeconds),
    light_seconds: number(sleep.lightSleepSeconds),
    rem_seconds: number(sleep.remSleepSeconds),
    awake_seconds: number(sleep.awakeSleepSeconds),
    nap_seconds: number(sleep.napTimeSeconds),
    score: number(object(scores.overall).value),
    score_qualifier: code(object(scores.overall).qualifierKey),
    start_local: localFromMillis(sleep.sleepStartTimestampLocal),
    end_local: localFromMillis(sleep.sleepEndTimestampLocal),
    need_minutes: number(object(sleep.sleepNeed).actual),
    awake_count: number(sleep.awakeCount),
    avg_sleep_stress: number(sleep.avgSleepStress, 1),
    avg_heart_rate_bpm: number(sleep.avgHeartRate),
    avg_respiration_brpm: number(sleep.averageRespirationValue, 1),
  };
}

// Null only when Garmin gives none of the values (a night without a reading can still have a weekly average).
function hrvView(summary) {
  if (!isObject(summary)) return null;
  const baseline = object(summary.baseline);
  const view = {
    last_night_avg_ms: number(summary.lastNightAvg),
    last_night_5min_high_ms: number(summary.lastNight5MinHigh),
    weekly_avg_ms: number(summary.weeklyAvg),
    status: code(summary.status),
    baseline_low_ms: number(baseline.balancedLow),
    baseline_high_ms: number(baseline.balancedUpper),
  };
  return Object.values(view).every(value => value === null) ? null : view;
}

// The wellness blocks of one daily summary; each block is null when Garmin has nothing for it.
function wellnessView(raw) {
  const day = isObject(raw) ? raw : null;
  const block = (name, view) => (isObject(day?.[name]) ? view(day[name]) : null);
  return {
    heart_rate: block('heartRate', value => ({ resting_bpm: number(value.restingValue), min_bpm: number(value.minValue),
      max_bpm: number(value.maxValue) })),
    stress: block('stress', value => ({ avg_level: level(value.avgLevel), max_level: level(value.maxLevel),
      qualifier: code(value.qualifier), rest_seconds: fromMillis(value.restDurationInMillis),
      low_seconds: fromMillis(value.lowStressDurationInMillis), medium_seconds: fromMillis(value.mediumStressDurationInMillis),
      high_seconds: fromMillis(value.highStressDurationInMillis) })),
    body_battery: block('bodyBattery', value => ({ min: number(value.minValue), max: number(value.maxValue),
      charged: number(value.chargedValue), drained: number(value.drainedValue), latest: number(value.latestValue) })),
    respiration: block('respiration', value => ({ avg_brpm: number(value.avgValue), min_brpm: number(value.minValue),
      max_brpm: number(value.maxValue) })),
    steps: day ? steps(day.movement) : null,
    intensity_minutes: block('intensityMinutes', value => ({ moderate: number(value.moderate),
      vigorous: number(value.vigorous), goal: number(value.goal) })),
    calories: block('calories', value => ({ total_kcal: number(value.burnedTotal), active_kcal: number(value.burnedActive),
      resting_kcal: number(value.burnedResting) })),
  };
}

const activityId = value => (Number.isSafeInteger(value) && value > 0 ? String(value)
  : typeof value === 'string' && /^[0-9]{1,20}$/.test(value) ? value : null);

// Fields shared by the list and the detail. `source` is a list entry or a detail's summaryDTO.
function activityFields(id, name, type, source) {
  return {
    id,
    name: shortText(name),
    type: code(type),
    start_local: localTime(source.startTimeLocal),
    duration_seconds: number(source.duration),
    distance_meters: number(source.distance),
    elevation_gain_meters: number(source.elevationGain),
    avg_hr_bpm: number(source.averageHR),
    max_hr_bpm: number(source.maxHR),
    aerobic_effect: number(source.aerobicTrainingEffect ?? source.trainingEffect, 1),
    anaerobic_effect: number(source.anaerobicTrainingEffect, 1),
    training_effect_label: code(source.trainingEffectLabel),
    training_load: number(source.activityTrainingLoad, 1),
    calories_kcal: number(source.calories),
  };
}

function activityListView(item) {
  const id = activityId(item?.activityId);
  return id ? activityFields(id, item.activityName, object(item.activityType).typeKey, item) : null;
}

// Seconds in each heart-rate zone; only present in the activity list entries.
function zones(item) {
  if (!isObject(item)) return null;
  const values = [1, 2, 3, 4, 5].map(zone => number(item[`hrTimeInZone_${zone}`]));
  return values.every(value => value === null) ? null
    : Object.fromEntries(values.map((value, index) => [`zone_${index + 1}`, value]));
}

function splitView(split, type) {
  return {
    type: code(split.splitType),
    count: number(split.noOfSplits),
    duration_seconds: number(split.duration),
    distance_meters: number(split.distance),
    elevation_gain_meters: number(split.elevationGain),
    avg_hr_bpm: number(split.averageHR),
    max_hr_bpm: number(split.maxHR),
    avg_pace_seconds_per_km: pace(split.averageSpeed, type),
  };
}

function activityDetailView(raw, id, listEntry) {
  const summary = object(raw.summaryDTO);
  const type = code(object(raw.activityTypeDTO).typeKey);
  return {
    ...activityFields(id, raw.activityName, type, summary),
    moving_duration_seconds: number(summary.movingDuration),
    elevation_loss_meters: number(summary.elevationLoss),
    min_hr_bpm: number(summary.minHR),
    hr_zones_seconds: zones(listEntry),
    avg_run_cadence_spm: number(summary.averageRunCadence),
    max_run_cadence_spm: number(summary.maxRunCadence),
    avg_power_watts: number(summary.averagePower),
    max_power_watts: number(summary.maxPower),
    normalized_power_watts: number(summary.normalizedPower),
    avg_speed_mps: number(summary.averageSpeed, 2),
    avg_pace_seconds_per_km: pace(summary.averageSpeed, type),
    splits: list(raw.splitSummaries).filter(isObject).slice(0, MAX_SPLITS).map(split => splitView(split, type)),
  };
}

// --- Service ------------------------------------------------------------------------------------
// `fetchUpstream`, `clock` and `timeoutMs` are injected by tests; production uses real fetch and time.
export function createGarminService(env, { fetchUpstream = (...args) => fetch(...args), clock = Date.now,
  timeoutMs = TIMEOUT_MS } = {}) {

  function apiKey() {
    const key = env.GARMIN_API_KEY;
    // Printable ASCII only: it travels in a header. A missing or malformed key means "not configured".
    if (typeof key !== 'string' || !/^[\x21-\x7e]{16,1024}$/.test(key)) throw new AppError(503, 'garmin_not_configured');
    return key;
  }

  // Parallel calls of this service (one HTTP or MCP request) share one token exchange. It lives here,
  // per request, and not at module level (see the token cache above).
  let pendingToken = null; // { key, promise }

  // Rejects when the time limit expires, whatever the runtime does with the fetch signal.
  function deadline(signal) {
    const expired = new Promise((_resolve, reject) => {
      const fail = () => reject(new AppError(502, 'garmin_unavailable'));
      if (signal.aborted) fail();
      else signal.addEventListener('abort', fail, { once: true });
    });
    expired.catch(() => {}); // only ever observed through Promise.race
    return expired;
  }

  // Reads the body with a size limit, racing every chunk against the time limit. '' for an empty body.
  async function readText(response, maxBytes, expired) {
    const reader = response.body?.getReader();
    if (!reader) return '';
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await Promise.race([reader.read(), expired]);
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new AppError(502, 'garmin_unavailable');
        chunks.push(value);
      }
    } catch (error) {
      reader.cancel().catch(() => {});
      if (error instanceof AppError) throw error;
      throw new AppError(502, 'garmin_unavailable'); // for example the stream failed mid-body
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return new TextDecoder().decode(bytes);
  }

  // One HTTPS call to the fixed host: returns { status, text }. The body is read (with a size limit)
  // only for a 200; Garmin's error bodies are never read or forwarded. Redirects are not followed,
  // nothing is cached by the platform, and the whole call, body included, has a time limit.
  // Every failure becomes a short code: the key, the token and Garmin's body never reach an error.
  async function call(method, path, authorization, accept, maxBytes) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const expired = deadline(controller.signal);
    try {
      let response;
      try {
        response = await Promise.race([fetchUpstream(`${GARMIN_HOST}${path}`, {
          method, redirect: 'manual', cache: 'no-store', signal: controller.signal,
          headers: { Accept: accept, Authorization: authorization },
        }), expired]);
      } catch {
        throw new AppError(502, 'garmin_unavailable');
      }
      if (response.status !== 200) {
        response.body?.cancel().catch(() => {});
        return { status: response.status, text: '' };
      }
      if (Number(response.headers.get('Content-Length')) > maxBytes) {
        response.body?.cancel().catch(() => {});
        throw new AppError(502, 'garmin_unavailable');
      }
      return { status: 200, text: await readText(response, maxBytes, expired) };
    } finally {
      clearTimeout(timer);
      controller.abort(); // releases anything still waiting on this call
    }
  }

  async function requestToken(key) {
    const { status, text } = await call('POST', TOKEN_PATH, `ApiKey ${key}`, '*/*', MAX_TOKEN_BYTES);
    if (status === 401 || status === 403) throw new AppError(502, 'garmin_key_rejected');
    if (status === 429) throw new AppError(429, 'garmin_rate_limited');
    if (status !== 200) throw new AppError(502, 'garmin_unavailable');
    const token = text.trim();
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(token)) throw new AppError(502, 'garmin_unavailable');
    return { key, token, expiresAt: tokenExpiry(token, clock()) };
  }

  async function getToken(key) {
    if (tokenCache?.key === key && clock() < tokenCache.expiresAt - REFRESH_MARGIN_MS) return tokenCache.token;
    if (pendingToken?.key !== key) {
      const promise = requestToken(key);
      pendingToken = { key, promise };
      promise.then(fresh => {
        // The key may have been renewed while this exchange was running: never cache the old one's token.
        if (env.GARMIN_API_KEY === fresh.key) tokenCache = fresh;
      }, () => {}).finally(() => { if (pendingToken?.promise === promise) pendingToken = null; });
    }
    return (await pendingToken.promise).token;
  }

  function forgetToken(token) {
    if (tokenCache?.token === token) tokenCache = null;
  }

  // GET a JSON resource. Returns null when Garmin has no data (204 or empty body).
  // A 401 means the cached token is no longer valid: get a new one and try once more.
  // `notFound` names the error for a 404 (an unknown activity); elsewhere a 404 is unexpected.
  async function getJson(path, { notFound = null } = {}) {
    const key = apiKey();
    let token = await getToken(key);
    let result = await call('GET', path, `Bearer ${token}`, 'application/json', MAX_RESPONSE_BYTES);
    if (result.status === 401) {
      forgetToken(token);
      token = await getToken(key);
      result = await call('GET', path, `Bearer ${token}`, 'application/json', MAX_RESPONSE_BYTES);
    }
    const { status, text } = result;
    if (status === 401 || status === 403) throw new AppError(502, 'garmin_key_rejected');
    if (status === 429) throw new AppError(429, 'garmin_rate_limited');
    if (status === 404 && notFound) throw new AppError(404, notFound);
    if (status === 204) return null;
    if (status !== 200) throw new AppError(502, 'garmin_unavailable'); // 3xx (not followed), 5xx, others
    if (!text.trim()) return null;
    try { return JSON.parse(text); }
    catch { throw new AppError(502, 'garmin_unavailable'); }
  }

  // Building the projection never fails with an internal error: unexpected upstream data is
  // reported as garmin_unavailable, like any other unusable Garmin answer.
  function project(build) {
    try { return build(); }
    catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(502, 'garmin_unavailable');
    }
  }

  // Only validated dates and digits are ever placed in a path or a query string.
  const query = values => new URLSearchParams(values).toString();
  const summariesPath = (start, end) => `/usersummary-service/v2/dailysummaries?${query({ startDate: start, endDate: end })}`;
  const activitiesPath = ({ limit, start_date, end_date }) => `/activitylist-service/activities/search/activities?${query({
    start: '0', limit: String(limit), ...(start_date ? { startDate: start_date } : {}), ...(end_date ? { endDate: end_date } : {}) })}`;

  return {
    // Recovery for one day: sleep, HRV and the daily summary, asked in parallel.
    async day(_owner, input = {}) {
      const { date = madridDate(clock()) } = parse(garminDayInput, input, invalid);
      apiKey();
      const [hrv, sleep, summaries] = await Promise.all([
        getJson(`/hrv-service/hrv/${date}`),
        getJson(`/sleep-service/sleep/dailySleep?${query({ date })}`),
        getJson(summariesPath(date, date)),
      ]);
      return project(() => {
        const summary = list(object(summaries).data).find(item => item?.calendarDate === date) ?? null;
        return { date, sleep: sleepView(sleep), hrv: hrvView(object(hrv).hrvSummary), ...wellnessView(summary) };
      });
    },

    // One row per day (null values when Garmin has nothing) and averages over the days that have each value.
    async trend(_owner, input) {
      const { start_date, end_date } = parse(garminTrendInput, input, invalid);
      apiKey();
      const [hrv, sleep, summaries] = await Promise.all([
        getJson(`/hrv-service/hrv/daily/${start_date}/${end_date}`),
        getJson(`/sleep-service/sleep/dailySleepSummariesByDate?${query({ startDate: start_date, endDate: end_date })}`),
        getJson(summariesPath(start_date, end_date)),
      ]);
      return project(() => {
        const byDate = items => new Map(list(items).filter(isObject).map(item => [item.calendarDate, item]));
        const hrvByDate = byDate(object(hrv).hrvSummaries);
        const sleepByDate = byDate(sleep);
        const summaryByDate = byDate(object(summaries).data);
        const days = [];
        for (let date = start_date; date <= end_date; date = addDays(date, 1)) {
          const night = sleepView(sleepByDate.get(date));
          const variability = hrvView(hrvByDate.get(date));
          const wellness = wellnessView(summaryByDate.get(date));
          days.push({
            date,
            sleep_seconds: night?.duration_seconds ?? null,
            sleep_score: night?.score ?? null,
            hrv_last_night_ms: variability?.last_night_avg_ms ?? null,
            hrv_status: variability?.status ?? null,
            resting_hr_bpm: wellness.heart_rate?.resting_bpm ?? null,
            stress_avg: wellness.stress?.avg_level ?? null,
            body_battery_max: wellness.body_battery?.max ?? null,
            body_battery_min: wellness.body_battery?.min ?? null,
            steps: wellness.steps,
          });
        }
        const averages = {};
        for (const field of ['sleep_seconds', 'sleep_score', 'hrv_last_night_ms', 'resting_hr_bpm', 'stress_avg',
          'body_battery_max', 'body_battery_min', 'steps']) {
          const value = average(days.map(day => day[field]));
          averages[field] = value === null ? null : number(value, ['sleep_seconds', 'steps'].includes(field) ? 0 : 1);
        }
        return { start_date, end_date, days, averages };
      });
    },

    // Activities, newest first (Garmin's order).
    async listActivities(_owner, input = {}) {
      const { limit = 20, ...dates } = parse(garminActivityListInput, input, invalid);
      apiKey();
      const items = await getJson(activitiesPath({ limit, ...dates }));
      return project(() => ({ activities: list(items).slice(0, limit).map(activityListView).filter(Boolean) }));
    },

    // One activity in detail. The time in each heart-rate zone only exists in the activity list, so
    // a second call lists the activities from the day before to the day after (in case Garmin filters
    // by the GMT date) and takes the zones of the one with the same id. If it fails, zones are null.
    async activity(_owner, input) {
      const { activity_id } = parse(garminActivityInput, input, invalid);
      apiKey();
      const raw = await getJson(`/activity-service/activity/${activity_id}`, { notFound: 'garmin_activity_not_found' });
      if (!isObject(raw) || activityId(raw.activityId) !== activity_id) throw new AppError(404, 'garmin_activity_not_found');
      const day = project(() => localTime(object(raw.summaryDTO).startTimeLocal)?.slice(0, 10));
      let listEntry = null;
      if (day && calendarDate.safeParse(day).success) {
        try {
          const items = await getJson(activitiesPath({ limit: 50, start_date: addDays(day, -1), end_date: addDays(day, 1) }));
          listEntry = list(items).find(item => activityId(item?.activityId) === activity_id) ?? null;
        } catch { /* zones are optional: the detail is still useful without them */ }
      }
      return project(() => activityDetailView(raw, activity_id, listEntry));
    },
  };
}
