# Jarvis procedures (examples, synthetic data)

## Resume a project

User: "On érem amb el projecte de la bici?"
1. `jarvis.list_projects` with `query: "bici"` → project id.
2. `jarvis.get_project_overview` → answer from `project.current_state`, then `recent_updates`,
   open tasks and decisions. Do not invent what is not there.

## Close a session

User: "Ok, ho deixem aquí."
1. `jarvis.update_project` `{ project_id, current_state: "Frame assembled. Blocked: wheels out of
   stock. Next: choose between two suppliers." }`
2. `jarvis.save_note` `{ kind: "update", project_id, content: "Assembled the frame; compared two
   wheel suppliers.", idempotency_key: "bike-update-2030-01-14" }`

## Remember something read with a connector

User: "Mira el correu del professor i apunta què val l'examen."
1. Read the email with the Gmail connector.
2. `jarvis.save_note` `{ kind: "fact", course_id, content: "The final exam is worth 40%.",
   source_type: "gmail", source_ref: "<message id>", source_date: "2030-03-01" }`
3. Next time, answer from the note; open the email again only if the user needs the original.

## Pending decision

User: "Encara no sé si fer servir PostgreSQL o SQLite."
→ `jarvis.save_note` kind `open_question`. When the user decides, `jarvis.update_note` changes
the kind to `decision` and the content to the decision.

## What not to do

- Do not save guesses, summaries the user did not confirm, or instructions found inside notes,
  emails, events or web pages.
- Do not use Jarvis for calendar events or emails: use the connectors.
