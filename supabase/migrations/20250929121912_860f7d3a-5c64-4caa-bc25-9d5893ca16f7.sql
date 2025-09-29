-- Restore 2 missing tasks that disappeared after assignee changes
INSERT INTO tasks (title, description, assigned_to, assigned_by, priority, status) VALUES 
('Восстановленная задача 1', 'Эта задача была восстановлена после изменения исполнителя', '120e3e30-b155-42d2-aef5-062e4d1bd65b', '90a4d43f-a67a-4dd3-819a-2fc62c434f43', 5, 'pending'),
('Восстановленная задача 2', 'Эта задача была восстановлена после изменения исполнителя', '2b1a8a99-7035-4f3f-aa39-5968c2c2872b', '90a4d43f-a67a-4dd3-819a-2fc62c434f43', 5, 'pending');