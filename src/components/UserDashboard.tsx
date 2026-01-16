import { useState, useEffect } from 'react';
import Tasks from '@/pages/Tasks';
import UserKPIContent from './UserKPIContent';
import UserKnowledgeContent from './UserKnowledgeContent';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { api } from '@/integrations/api/client';
import TabContent from './TabContent';

const tabToIndex: Record<string, number> = {
  tasks: 0,
  kpi: 1,
  knowledge: 2,
};

interface UserDashboardProps {
  activeTab: string;
}

const UserDashboard = ({ activeTab }: UserDashboardProps) => {
  const { user } = useAuth();
  const { isAdmin } = useUserRole(user);
  const [profile, setProfile] = useState<any>(null);
  
  const activeIndex = tabToIndex[activeTab] ?? 0;

  // Fetch user profile for KPI
  useEffect(() => {
    const fetchProfile = async () => {
      if (user) {
        try {
          const profileData = await api.get('/profiles/me');
          setProfile(profileData);
        } catch (error) {
          console.error('Error fetching profile:', error);
        }
      }
    };
    fetchProfile();
  }, [user]);

  return (
    <TabContent activeIndex={activeIndex}>
      {/* Tasks */}
      <div>
        <Tasks />
      </div>

      {/* KPI */}
      <div>
        <UserKPIContent profile={profile} isAdmin={isAdmin} />
      </div>

      {/* Knowledge Base */}
      <div>
        <UserKnowledgeContent isAdmin={isAdmin} />
      </div>
    </TabContent>
  );
};

export default UserDashboard;
