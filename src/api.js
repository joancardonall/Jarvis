import { AppError } from './errors.js';
import { SYNC_MAX_BYTES } from './gym.js';

// HTTP adapter for the domain services: the same operations the MCP tools expose.
// Returns a [body, status] pair, or throws 404 when no route matches.

function objectBody(body, code) {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || 'idempotency_key' in body) {
    throw new AppError(422, code);
  }
  return body;
}

// Query strings are text; listed numeric and boolean filters are converted before validation.
function filters(url, { numbers = ['limit'], booleans = [] } = {}) {
  const input = {};
  for (const [name, value] of url.searchParams) {
    if (numbers.includes(name)) input[name] = /^[0-9]{1,4}$/.test(value) ? Number(value) : value;
    else if (booleans.includes(name)) input[name] = value === 'true' ? true : value === 'false' ? false : value;
    else input[name] = value;
  }
  return input;
}

export async function handleApi(request, url, { services, owner, readJson, sendSummary }) {
  const { projects, tasks, notes, summary, courses, gym, coach, garmin } = services;
  const [, collection, id, action, ...rest] = url.pathname.slice('/api/v1'.length).split('/');
  if (!url.pathname.startsWith('/api/v1/') || rest.length) throw new AppError(404, 'route_not_found');
  // The route name replaces ids with ":id" so the switch below can match it.
  const parts = [collection];
  if (collection === 'garmin') {
    // "garmin/<resource>[/<id>]": a fixed resource name, then an optional Garmin activity id.
    if (id) parts.push(id);
    if (action) parts.push(':id');
  } else if (collection === 'daily-summary') {
    // "daily-summary/send" is an action on a collection without ids.
    if (id) parts.push(id);
    if (action) parts.push(action);
  } else {
    // Everything else is "<collection>/<id>[/<action>]".
    if (id) parts.push(':id');
    if (action) parts.push(action);
  }
  const route = `${request.method} ${parts.join('/')}`;
  // The idempotency key travels in a header, never in the JSON body.
  const creation = async code => {
    const body = objectBody(await readJson(request), code);
    const key = request.headers.get('Idempotency-Key');
    return { ...body, ...(key === null ? {} : { idempotency_key: key }) };
  };
  const change = async (code, name) => ({ ...objectBody(await readJson(request), code), [name]: id });

  switch (route) {
    case 'POST projects': return [await projects.create(owner, await creation('invalid_project')), 201];
    case 'GET projects': return [await projects.list(owner, filters(url))];
    case 'GET projects/:id': return [await projects.get(owner, { project_id: id })];
    case 'PATCH projects/:id': return [await projects.update(owner, await change('invalid_project_update', 'project_id'))];
    case 'GET projects/:id/overview': return [await services.overview(owner, { project_id: id })];
    case 'POST tasks': return [await tasks.create(owner, await creation('invalid_task')), 201];
    case 'GET tasks': return [await tasks.list(owner, filters(url))];
    case 'PATCH tasks/:id': return [await tasks.update(owner, await change('invalid_task_update', 'task_id'))];
    case 'POST notes': return [await notes.create(owner, await creation('invalid_note')), 201];
    case 'GET notes': return [await notes.search(owner, filters(url, { booleans: ['include_inactive'] }))];
    case 'PATCH notes/:id': return [await notes.update(owner, await change('invalid_note_update', 'note_id'))];
    case 'POST courses': return [await courses.create(owner, await creation('invalid_course')), 201];
    case 'GET courses': return [await courses.list(owner, filters(url))];
    case 'PATCH courses/:id': return [await courses.update(owner, await change('invalid_course_update', 'course_id'))];
    case 'GET courses/:id/overview': return [await courses.overview(owner, { course_id: id })];
    case 'PUT courses/:id/groups': return [await courses.saveGroup(owner, await change('invalid_course_group', 'course_id'))];
    case 'GET export': return [await services.exportData(owner)];
    case 'GET daily-summary': return [await summary.daily(owner, filters(url))];
    case 'POST daily-summary/send': return [await sendSummary(owner)];
    // Gym app (the only routes a 'gym' token may call, see index.js). Only the sync route accepts
    // a body larger than 16 KiB. summary, exercise-history and workouts are the coach reads that
    // the MCP tools also expose (src/gym-coach.js).
    case 'POST gym/:id': if (id === 'sync') return [await gym.sync(owner, await readJson(request, SYNC_MAX_BYTES))];
      throw new AppError(404, 'route_not_found');
    case 'GET gym/:id':
      if (id === 'changes') return [await gym.changes(owner, filters(url))];
      if (id === 'summary') return [await coach.trainingSummary(owner, filters(url))];
      if (id === 'exercise-history') return [await coach.exerciseHistory(owner, filters(url, { numbers: ['sessions'] }))];
      if (id === 'workouts') return [await coach.listWorkouts(owner, filters(url, { booleans: ['include_sets'] }))];
      throw new AppError(404, 'route_not_found');
    // Live, read-only Garmin data (docs/COACH.md): nothing is stored.
    case 'GET garmin/day': return [await garmin.day(owner, filters(url))];
    case 'GET garmin/trend': return [await garmin.trend(owner, filters(url))];
    case 'GET garmin/activities': return [await garmin.listActivities(owner, filters(url))];
    case 'GET garmin/activities/:id': return [await garmin.activity(owner, { ...filters(url, { numbers: [] }), activity_id: action })];
    default: throw new AppError(404, 'route_not_found');
  }
}
