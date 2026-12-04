import { createProjectService, projectLookup, projectView } from './projects.js';
import { createTaskService, taskView } from './tasks.js';
import { createNoteService, noteView } from './notes.js';
import { createCourseService, courseView, groupView } from './courses.js';
import { OVERVIEW_DOCUMENTS, createDocumentService, documentView } from './documents.js';
import { createSummaryService } from './summary.js';
import { createGymService, exerciseView, setView, templateView, workoutView } from './gym.js';
import { createCoachService } from './gym-coach.js';
import { parse } from './validation.js';

// Kept small enough for one response of the database driver and of an MCP client.
const EXPORT_LIMIT = 1000;
const RECENT_UPDATES = 5;
const EXPORT_VIEWS = { projects: projectView, tasks: taskView, notes: noteView, courses: courseView, course_groups: groupView };
// Gym rows are small and many (one per set), so sets and workouts get higher caps: about 20,000
// sets (~5 MB of JSON) is years of training. Sets are flat, with their workout and status.
const GYM_EXPORT = {
  gym_exercises: { view: exerciseView, cap: EXPORT_LIMIT },
  gym_templates: { view: templateView, cap: EXPORT_LIMIT },
  gym_workouts: { view: row => { const { sets: _sets, ...view } = workoutView(row); return view; }, cap: 5000 },
  gym_sets: { view: row => ({ ...setView(row), workout_id: row.workout_id, status: row.status }), cap: 20000 },
};

// Builds every domain service on top of one repository. API and MCP both call these services
// directly, so the two transports can never disagree about rules or ownership.
export function createServices(repository, clock = Date.now) {
  const projects = createProjectService(repository, clock);
  const gym = createGymService(repository, clock);
  return {
    projects,
    tasks: createTaskService(repository, clock),
    notes: createNoteService(repository, clock),
    courses: createCourseService(repository, clock),
    documents: createDocumentService(repository, clock),
    summary: createSummaryService(repository, clock),
    gym,
    // Read-only training summaries for Claude, built on the gym service's owner-scoped reads.
    coach: createCoachService(gym, clock),
    // Everything a new conversation needs about one project, in a single call.
    async overview(owner, input) {
      const { project_id } = parse(projectLookup, input, 'invalid_project_id');
      const project = await projects.get(owner, { project_id }); // throws 404 when missing or foreign
      // The project's current state comes first (inside `project`), then the latest log entries,
      // open tasks, the rest of its active notes (the log entries are not repeated there) and the
      // titles of its active documents (their text is read with get_document).
      const [tasks, notes, updates, documents] = await Promise.all([
        repository.listTasks(owner, { project_id, status: 'open', due_before: null, limit: 101 }),
        repository.searchNotes(owner, { query: null, kind: null, project_id, include_inactive: false, limit: 101,
          exclude_updates: true }),
        repository.searchNotes(owner, { query: null, kind: 'update', project_id, include_inactive: false, limit: RECENT_UPDATES }),
        repository.listDocuments(owner, { project_id, course_id: null, kind: null, tag: null, status: 'active',
          limit: OVERVIEW_DOCUMENTS + 1 }),
      ]);
      return { project, recent_updates: updates.map(noteView), open_tasks: tasks.slice(0, 100).map(taskView),
        notes: notes.slice(0, 100).map(noteView), documents: documents.slice(0, OVERVIEW_DOCUMENTS).map(documentView),
        truncated: tasks.length > 100 || notes.length > 100 || documents.length > OVERVIEW_DOCUMENTS };
    },
    // Portability: everything stored about the owner, including inactive, cancelled and archived
    // items, in the same public form the other operations return.
    async exportData(owner) {
      const result = { exported_at: new Date(clock()).toISOString(), truncated: false };
      // truncated_tables names every list that was cut at its cap, so a partial export is never
      // mistaken for a complete one.
      result.truncated_tables = [];
      for (const [table, view] of Object.entries(EXPORT_VIEWS)) {
        const rows = await repository.exportTable(owner, table, EXPORT_LIMIT + 1);
        if (rows.length > EXPORT_LIMIT) result.truncated_tables.push(table);
        result[table] = rows.slice(0, EXPORT_LIMIT).map(view);
      }
      for (const [table, { view, cap }] of Object.entries(GYM_EXPORT)) {
        const rows = await repository.exportGymTable(owner, table, cap + 1);
        if (rows.length > cap) result.truncated_tables.push(table);
        result[table] = rows.slice(0, cap).map(view);
      }
      // Documents: metadata of every document, archived ones included, never the text (D035).
      const documents = await repository.exportDocuments(owner, EXPORT_LIMIT + 1);
      if (documents.length > EXPORT_LIMIT) result.truncated_tables.push('documents');
      result.documents = documents.slice(0, EXPORT_LIMIT).map(documentView);
      result.truncated = result.truncated_tables.length > 0;
      return result;
    },
  };
}
