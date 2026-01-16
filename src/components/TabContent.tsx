import { ReactNode, useState, useEffect, useRef } from 'react';

interface TabContentProps {
  activeIndex: number;
  children: ReactNode[];
}

const TabContent = ({ activeIndex, children }: TabContentProps) => {
  const [direction, setDirection] = useState<'left' | 'right'>('right');
  const [prevIndex, setPrevIndex] = useState(activeIndex);
  const [visibleIndices, setVisibleIndices] = useState<Set<number>>(new Set([activeIndex]));
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (activeIndex !== prevIndex) {
      setDirection(activeIndex > prevIndex ? 'right' : 'left');
      
      // Show both tabs during transition
      setVisibleIndices(new Set([prevIndex, activeIndex]));
      
      // Clear any pending timeout
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      
      // After animation completes, hide the previous tab
      timeoutRef.current = setTimeout(() => {
        setVisibleIndices(new Set([activeIndex]));
        setPrevIndex(activeIndex);
      }, 350); // slightly longer than animation duration (300ms)
    }
  }, [activeIndex, prevIndex]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  return (
    <div className="relative overflow-hidden w-full">
      <div 
        className="flex transition-transform duration-300 ease-out"
        style={{ transform: `translateX(-${activeIndex * 100}%)` }}
      >
        {children.map((child, index) => {
          const isVisible = visibleIndices.has(index);
          const isActive = index === activeIndex;
          
          return (
            <div
              key={index}
              className="w-full flex-shrink-0"
              style={{ 
                minWidth: '100%',
                visibility: isVisible ? 'visible' : 'hidden',
                height: isActive || isVisible ? 'auto' : 0,
                overflow: isActive ? 'visible' : 'hidden'
              }}
            >
              {child}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default TabContent;
