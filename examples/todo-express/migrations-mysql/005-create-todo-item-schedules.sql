CREATE TABLE todo_item_schedules (
  id VARCHAR(191) PRIMARY KEY,
  depends_on VARCHAR(191),
  available_from VARCHAR(40),
  available_until VARCHAR(40),
  FOREIGN KEY (id) REFERENCES todo_items(id) ON DELETE CASCADE,
  FOREIGN KEY (depends_on) REFERENCES todo_items(id) ON DELETE SET NULL
) ENGINE=InnoDB COLLATE=utf8mb4_0900_bin;
