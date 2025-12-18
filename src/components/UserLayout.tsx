import { ReactNode, useEffect, useState, useRef } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { LogOut, User, ListTodo, TrendingUp, MessageSquare, GitBranch } from 'lucide-react';
import { cn } from '@/lib/utils';
import { supabase } from '@/integrations/supabase/client';
import VoiceCall from '@/components/VoiceCall';
import IncomingCallDialog from '@/components/IncomingCallDialog';
import WorkspaceSwitcher from '@/components/WorkspaceSwitcher';
import { playIncomingCallSound, stopIncomingCallSound } from '@/utils/sounds';

interface UserLayoutProps {
  children: ReactNode;
  username?: string;
}
const UserLayout = ({ children, username }: UserLayoutProps) => {
  const { signOut, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [incomingCall, setIncomingCall] = useState<{ userId: string; username: string } | null>(null);
  const [activeCall, setActiveCall] = useState<{ userId: string; username: string } | null>(null);
  const callSignalsChannelRef = useRef<any>(null);

  useEffect(() => {
    if (!user) return;

    if (callSignalsChannelRef.current) {
      supabase.removeChannel(callSignalsChannelRef.current);
      callSignalsChannelRef.current = null;
    }

    const channelName = `incoming-calls-global-${user.id}-${Date.now()}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'call_signals',
          filter: `receiver_id=eq.${user.id}`,
        },
        async (payload) => {
          console.log('UserLayout: Incoming call signal:', payload);
          if (payload.new.signal_type === 'offer') {
            const { data: callerProfile } = await supabase
              .from('profiles')
              .select('username')
              .eq('user_id', payload.new.caller_id)
              .single();

            if (callerProfile) {
              setIncomingCall({
                userId: payload.new.caller_id,
                username: callerProfile.username,
              });
              playIncomingCallSound();
            }
          }
        }
      )
      .subscribe((status) => {
        console.log('UserLayout: Call signals subscription status:', status);
      });

    callSignalsChannelRef.current = channel;

    return () => {
      if (callSignalsChannelRef.current) {
        supabase.removeChannel(callSignalsChannelRef.current);
        callSignalsChannelRef.current = null;
      }
    };
  }, [user]);

  const handleAcceptCall = () => {
    if (!incomingCall || !user) return;
    stopIncomingCallSound();
    setActiveCall({
      ...incomingCall,
      username: incomingCall.username,
    });
    setIncomingCall(null);
  };

  const handleRejectCall = async () => {
    if (!incomingCall || !user) return;
    stopIncomingCallSound();
    await supabase.from('call_signals').insert([{ 
      caller_id: user.id, 
      receiver_id: incomingCall.userId, 
      signal_type: 'call-end', 
      signal_data: {} 
    }]);
    setIncomingCall(null);
  };

  const handleEndCall = () => {
    setActiveCall(null);
  };

  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-6">
              <div className="flex items-center gap-2">
                <User className="w-6 h-6" />
                <span className="font-semibold">SwiftTask</span>
              </div>
              
              <nav className="flex items-center gap-1">
                <NavLink
                  to="/"
                  end
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2",
                      isActive
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                    )
                  }
                >
                  <ListTodo className="w-4 h-4" />
                  Задачи
                </NavLink>
                <NavLink
                  to="/kpi"
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2",
                      isActive
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                    )
                  }
                >
                  <TrendingUp className="w-4 h-4" />
                  KPI
                </NavLink>
                <NavLink
                  to="/knowledge"
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2",
                      isActive
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                    )
                  }
                >
                  <MessageSquare className="w-4 h-4" />
                  Методичка
                </NavLink>
                <a
                  href="https://git.swifttask.ru/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2 border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                >
                  <GitBranch className="w-4 h-4" />
                  Git
                </a>
              </nav>
            </div>

            <div className="flex items-center gap-4">
              <WorkspaceSwitcher />
              {username && (
                <span className="text-sm text-muted-foreground">
                  Добро пожаловать, {username}!
                </span>
              )}
              <Button variant="outline" onClick={handleSignOut}>
                <LogOut className="w-4 h-4 mr-2" />
                Выйти
              </Button>
            </div>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-8">
        {children}
      </main>

      {activeCall && user && (
        <VoiceCall
          currentUserId={user.id}
          targetUserId={activeCall.userId}
          targetUsername={activeCall.username}
          onCallEnd={handleEndCall}
          isIncoming
        />
      )}

      {user && !location.pathname.includes('/chat') && (
        <IncomingCallDialog
          open={!!incomingCall}
          callerUsername={incomingCall?.username || ''}
          onAccept={handleAcceptCall}
          onReject={handleRejectCall}
        />
      )}
    </div>
  );
};

export default UserLayout;
