import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Copy, Check } from 'lucide-react';
import { cn } from '@/lib/utils';

interface TaskDescriptionProps {
  description: string;
  className?: string;
}

const TaskDescription = ({ description, className }: TaskDescriptionProps) => {
  const [copiedBlocks, setCopiedBlocks] = useState<Set<number>>(new Set());

  const copyToClipboard = async (text: string, blockIndex: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBlocks(prev => new Set(prev).add(blockIndex));
      setTimeout(() => {
        setCopiedBlocks(prev => {
          const newSet = new Set(prev);
          newSet.delete(blockIndex);
          return newSet;
        });
      }, 2000);
    } catch (err) {
      console.error('Failed to copy text: ', err);
    }
  };

  const parseDescription = (text: string) => {
    const parts = text.split(/(```[\s\S]*?```)/g);
    
    return parts.map((part, index) => {
      if (part.startsWith('```') && part.endsWith('```')) {
        const code = part.slice(3, -3).trim();
        const isCopied = copiedBlocks.has(index);
        
        return (
          <div key={index} className="my-4 relative group">
            <div className="bg-muted/50 rounded-lg border overflow-hidden">
              <div className="flex items-center justify-between px-4 py-2 border-b bg-muted/30">
                <span className="text-xs font-medium text-muted-foreground">Код</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 w-6 p-0 opacity-0 group-hover:opacity-100 transition-opacity"
                  onClick={() => copyToClipboard(code, index)}
                >
                  {isCopied ? (
                    <Check className="h-3 w-3 text-green-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </Button>
              </div>
              <pre className="p-4 overflow-x-auto text-sm">
                <code className="text-foreground font-mono">{code}</code>
              </pre>
            </div>
          </div>
        );
      } else {
        return (
          <div key={index} className="whitespace-pre-wrap text-sm text-muted-foreground leading-relaxed">
            {part}
          </div>
        );
      }
    });
  };

  return (
    <div className={cn("space-y-2", className)}>
      {parseDescription(description)}
    </div>
  );
};

export default TaskDescription;