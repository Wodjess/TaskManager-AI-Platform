-- Insert test task for Wodjess26 that is 5 hours overdue
INSERT INTO tasks (
  title, 
  description, 
  status, 
  estimated_hours, 
  assigned_to, 
  assigned_by, 
  deadline, 
  completed_at,
  priority
) VALUES (
  'Тестовая просроченная задача',
  'Задача для проверки системы штрафов за просрочку выполнения',
  'completed',
  10,
  '64d9a34c-1987-441c-b619-28c5b972df2f',
  '64d9a34c-1987-441c-b619-28c5b972df2f',
  NOW() - INTERVAL '5 hours',
  NOW(),
  5
);