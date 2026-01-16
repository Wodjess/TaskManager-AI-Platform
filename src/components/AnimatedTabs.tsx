import { useState, useRef, useEffect, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface Tab {
  id: string;
  label: string;
  icon?: ReactNode;
}

interface AnimatedTabsProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
  children: ReactNode[];
  className?: string;
}

const AnimatedTabs = ({ tabs, activeTab, onTabChange, children, className }: AnimatedTabsProps) => {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [indicatorStyle, setIndicatorStyle] = useState({ left: 0, width: 0 });
  const [direction, setDirection] = useState<'left' | 'right'>('right');
  const prevIndexRef = useRef(tabs.findIndex(t => t.id === activeTab));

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

  // Determine animation direction
  useEffect(() => {
    if (activeIndex > prevIndexRef.current) {
      setDirection('right');
    } else if (activeIndex < prevIndexRef.current) {
      setDirection('left');
    }
    prevIndexRef.current = activeIndex;
  }, [activeIndex]);

  const handleTabClick = (tabId: string, index: number) => {
    const currentIndex = tabs.findIndex(t => t.id === activeTab);
    if (index > currentIndex) {
      setDirection('right');
    } else if (index < currentIndex) {
      setDirection('left');
    }
    onTabChange(tabId);
  };

  return (
    <div className={cn("w-full", className)}>
      {/* Tab Navigation */}
      <nav className="relative flex items-center gap-1 p-1 rounded-lg bg-muted/50">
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
            onClick={() => handleTabClick(tab.id, index)}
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

      {/* Content Area with Swipe Animation */}
      <div className="relative mt-6 overflow-hidden">
        <div 
          className="flex transition-transform duration-300 ease-out"
          style={{
            transform: `translateX(-${activeIndex * 100}%)`,
            width: `${children.length * 100}%`,
          }}
        >
          {children.map((child, index) => (
            <div
              key={tabs[index]?.id || index}
              className="w-full flex-shrink-0"
              style={{ width: `${100 / children.length}%` }}
            >
              {child}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default AnimatedTabs;
