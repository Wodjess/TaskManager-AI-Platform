import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { AuthBackground } from '@/components/AuthBackground';
import { api } from '@/integrations/api/client';
import { Bell, X } from 'lucide-react';
import { 
  isNotificationSupported, 
  getNotificationPermission, 
  requestNotificationPermission 
} from '@/utils/notifications';

const Auth = () => {
  const navigate = useNavigate();
  const {
    user,
    signIn,
    signUp
  } = useAuth();
  const { toast } = useToast();
  const [isLoading, setIsLoading] = useState(false);
  const [showNotificationPrompt, setShowNotificationPrompt] = useState(false);
  const [notificationStatus, setNotificationStatus] = useState<NotificationPermission>('default');
  const [isExiting, setIsExiting] = useState(false);

  // Check notification status on mount
  useEffect(() => {
    if (isNotificationSupported()) {
      const permission = getNotificationPermission();
      setNotificationStatus(permission);
      // Show prompt only if permission is default (not yet asked)
      setShowNotificationPrompt(permission === 'default');
    }
  }, []);

  // Handle exit animation when user logs in
  useEffect(() => {
    if (user && !isExiting) {
      setIsExiting(true);
    }
  }, [user, isExiting]);

  // Navigate after exit animation completes
  useEffect(() => {
    if (isExiting) {
      const timer = setTimeout(() => {
        navigate('/', { replace: true });
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [isExiting, navigate]);

  const handleEnableNotifications = async () => {
    const granted = await requestNotificationPermission();
    setNotificationStatus(granted ? 'granted' : 'denied');
    setShowNotificationPrompt(false);
    
    if (granted) {
      toast({
        title: 'Уведомления включены',
        description: 'Вы будете получать уведомления о новых задачах',
      });
    }
  };

  const handleDismissNotificationPrompt = () => {
    setShowNotificationPrompt(false);
  };

  const checkInvitation = async (email: string): Promise<string | null> => {
    try {
      const response = await api.post<{ invitation_id: string | null }>('/auth/invitations/check', {
        email,
      });
      return response.invitation_id;
    } catch (error) {
      console.error('Error checking invitation:', error);
      return null;
    }
  };

  const handleSignIn = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);
    const formData = new FormData(e.currentTarget);
    const email = formData.get('email') as string;
    const password = formData.get('password') as string;
    await signIn(email, password);
    setIsLoading(false);
  };

  const handleSignUp = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);
    const formData = new FormData(e.currentTarget);
    const email = formData.get('email') as string;
    const password = formData.get('password') as string;
    const username = formData.get('username') as string;
    const fullName = formData.get('fullName') as string;

    // Check invitation before registration
    const invitationId = await checkInvitation(email);
    if (!invitationId) {
      toast({
        variant: "destructive",
        title: "Регистрация невозможна",
        description: "Регистрация возможна только по приглашению. Обратитесь к администратору.",
      });
      setIsLoading(false);
      return;
    }

    await signUp(invitationId, password, username, fullName);
    setIsLoading(false);
  };

  return (
    <div className={`min-h-screen flex items-center justify-center p-4 relative overflow-hidden ${isExiting ? 'animate-auth-fade-out' : ''}`}>
      <AuthBackground />
      <div className="w-full max-w-md space-y-4 animate-fade-in">
        {/* Notification prompt */}
        {showNotificationPrompt && notificationStatus === 'default' && (
          <Card className="backdrop-blur-sm bg-primary/5 border-primary/20 shadow-lg">
            <CardContent className="p-4">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-full bg-primary/10">
                  <Bell className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    Уведомления о новых задачах
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Получайте уведомления даже когда браузер закрыт
                  </p>
                  <div className="flex gap-2 mt-3">
                    <Button 
                      size="sm" 
                      onClick={handleEnableNotifications}
                      className="h-8"
                    >
                      Разрешить
                    </Button>
                    <Button 
                      size="sm" 
                      variant="ghost" 
                      onClick={handleDismissNotificationPrompt}
                      className="h-8"
                    >
                      Позже
                    </Button>
                  </div>
                </div>
                <Button 
                  size="icon" 
                  variant="ghost" 
                  className="h-6 w-6 shrink-0" 
                  onClick={handleDismissNotificationPrompt}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Auth card */}
        <Card className="backdrop-blur-sm bg-card/80 border-border/50 shadow-2xl">
          <CardHeader className="text-center">
            <CardTitle className="text-2xl text-foreground">
              Swift Task
            </CardTitle>
            <CardDescription>Войдите в свой аккаунт</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="signin" className="w-full">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="signin">Вход</TabsTrigger>
                <TabsTrigger value="signup">Регистрация</TabsTrigger>
              </TabsList>
              
              <TabsContent value="signin">
                <form onSubmit={handleSignIn} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="signin-email">Email</Label>
                    <Input id="signin-email" name="email" type="email" placeholder="nick@example.com" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="signin-password">Пароль</Label>
                    <Input id="signin-password" name="password" type="password" placeholder="Введите пароль" required />
                  </div>
                  <Button type="submit" className="w-full" disabled={isLoading}>
                    {isLoading ? 'Входим...' : 'Войти'}
                  </Button>
                </form>
              </TabsContent>
              
              <TabsContent value="signup">
                <form onSubmit={handleSignUp} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="signup-email">Email</Label>
                    <Input id="signup-email" name="email" type="email" placeholder="your@example.com" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="signup-username">Имя пользователя</Label>
                    <Input id="signup-username" name="username" type="text" placeholder="Введите имя пользователя" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="signup-fullname">Полное имя</Label>
                    <Input id="signup-fullname" name="fullName" type="text" placeholder="Введите полное имя" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="signup-password">Пароль</Label>
                    <Input id="signup-password" name="password" type="password" placeholder="Создайте пароль" required />
                  </div>
                  <Button type="submit" className="w-full" disabled={isLoading}>
                    {isLoading ? 'Регистрируемся...' : 'Зарегистрироваться'}
                  </Button>
                </form>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export default Auth;
