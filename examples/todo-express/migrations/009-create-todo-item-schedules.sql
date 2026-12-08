CREATE TABLE todo_item_schedules (
  id text PRIMARY KEY REFERENCES todo_items(id) ON DELETE CASCADE,
  depends_on text REFERENCES todo_items(id) ON DELETE SET NULL,
  available_from text,
  available_until text
);
