import { useState, useRef, useEffect, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface Tab {
  id: string;
  label: string;
  icon?: ReactNode;
}

interface TabsNavigationProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
  className?: string;
}

// Separate navigation component for placing in header
export const TabsNavigation = ({ tabs, activeTab, onTabChange, className }: TabsNavigationProps) => {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [indicatorStyle, setIndicatorStyle] = useState({ left: 0, width: 0 });

  const activeIndex = tabs.findIndex(t => t.id === activeTab);

  // Update indicator position when active tab changes
  useEffect(() => {
    const activeTabElement = tabRefs.current[activeIndex];
    if (activeTabElement) {
      setIndicatorStyle({
        left: activeTabElement.offsetLeft,
        width: activeTabElement.offsetWidth,
      });
    }
  }, [activeIndex]);

  return (
    <nav className={cn("relative flex items-center gap-1 p-1 rounded-lg bg-muted/50", className)}>
      {/* Sliding Indicator */}
      <div
        className="absolute h-[calc(100%-8px)] bg-background rounded-md shadow-sm border border-primary/20 transition-all duration-300 ease-out"
        style={{
          left: indicatorStyle.left,
          width: indicatorStyle.width,
          top: 4,
        }}
      />
      
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={(el) => { tabRefs.current[index] = el; }}
          onClick={() => onTabChange(tab.id)}
          className={cn(
            "relative z-10 flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors duration-200",
            activeTab === tab.id
              ? "text-primary"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {tab.icon}
          {tab.label}
        </button>
      ))}
    </nav>
  );
};

interface TabsContentProps {
  tabs: Tab[];
  activeTab: string;
  children: ReactNode[];
  className?: string;
}

// Separate content component with swipe animation
export const TabsContent = ({ tabs, activeTab, children, className }: TabsContentProps) => {
  const activeIndex = tabs.findIndex(t => t.id === activeTab);

  return (
    <div className={cn("relative overflow-hidden", className)}>
      <div 
        className="flex transition-transform duration-300 ease-out"
        style={{
          transform: `translateX(-${activeIndex * 100}%)`,
        }}
      >
        {children.map((child, index) => (
          <div
            key={tabs[index]?.id || index}
            className="w-full flex-shrink-0 min-w-full"
          >
            {child}
          </div>
        ))}
      </div>
    </div>
  );
};

// Combined component for backward compatibility
interface AnimatedTabsProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
  children: ReactNode[];
  className?: string;
}

const AnimatedTabs = ({ tabs, activeTab, onTabChange, children, className }: AnimatedTabsProps) => {
  return (
    <div className={cn("w-full", className)}>
      <TabsNavigation 
        tabs={tabs} 
        activeTab={activeTab} 
        onTabChange={onTabChange} 
      />
      <div className="mt-6">
        <TabsContent 
          tabs={tabs} 
          activeTab={activeTab}
        >
          {children}
        </TabsContent>
      </div>
    </div>
  );
};

export default AnimatedTabs;
