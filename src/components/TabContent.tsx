import { ReactNode, useState, useEffect } from 'react';

interface TabContentProps {
  activeIndex: number;
  children: ReactNode[];
}

const TabContent = ({ activeIndex, children }: TabContentProps) => {
  const [direction, setDirection] = useState<'left' | 'right'>('right');
  const [prevIndex, setPrevIndex] = useState(activeIndex);

  useEffect(() => {
    if (activeIndex !== prevIndex) {
      setDirection(activeIndex > prevIndex ? 'right' : 'left');
      setPrevIndex(activeIndex);
    }
  }, [activeIndex, prevIndex]);

  return (
    <div className="relative overflow-hidden w-full">
      <div 
        className="flex transition-transform duration-300 ease-out"
        style={{ transform: `translateX(-${activeIndex * 100}%)` }}
      >
        {children.map((child, index) => (
          <div
            key={index}
            className="w-full flex-shrink-0"
            style={{ 
              minWidth: '100%',
              visibility: index === activeIndex ? 'visible' : 'hidden',
              height: index === activeIndex ? 'auto' : 0,
              overflow: index === activeIndex ? 'visible' : 'hidden'
            }}
          >
            {child}
          </div>
        ))}
      </div>
    </div>
  );
};

export default TabContent;
