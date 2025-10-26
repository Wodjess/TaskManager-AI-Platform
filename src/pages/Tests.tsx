import { useNavigate } from 'react-router-dom';
import UserLayout from '@/components/UserLayout';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Construction } from 'lucide-react';

const Tests = () => {
  const navigate = useNavigate();

  return (
    <UserLayout>
      <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-6">
        <Construction className="w-24 h-24 text-muted-foreground" />
        <div className="text-center space-y-2">
          <h1 className="text-3xl font-bold">Раздел в разработке</h1>
          <p className="text-muted-foreground text-lg">
            Функциональность тестирования в настоящее время недоступна
          </p>
        </div>
        <Alert className="max-w-md">
          <AlertDescription>
            Этот раздел находится в стадии разработки и будет доступен в ближайшее время.
          </AlertDescription>
        </Alert>
        <Button onClick={() => navigate('/')} variant="outline">
          Вернуться к задачам
        </Button>
      </div>
    </UserLayout>
  );
};

export default Tests;
