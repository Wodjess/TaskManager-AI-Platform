-- Удаляем старую политику для обновления задач пользователями
DROP POLICY IF EXISTS "Users can update their assigned tasks status" ON public.tasks;

-- Создаем новую политику, позволяющую пользователям обновлять свои назначенные задачи
CREATE POLICY "Users can update their assigned tasks" 
ON public.tasks 
FOR UPDATE 
USING (auth.uid() = assigned_to);