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

  // Helper function to parse quoted text
  const parseQuotedText = (text: string) => {
    const parts = text.split(/(".*?")/g);
    return parts.map((part, partIndex) => {
      if (part.startsWith('"') && part.endsWith('"') && part.length > 2) {
        const quotedText = part.slice(1, -1);
        return (
          <span key={partIndex} className="bg-primary/20 text-primary px-2 py-1 rounded-md font-medium border border-primary/30">
            {quotedText}
          </span>
        );
      }
      return part;
    });
  };

  const parseDescription = (text: string) => {
    const parts = text.split(/(```[\s\S]*?```)/g);
    
    return parts.map((part, index) => {
      if (part.startsWith('```') && part.endsWith('```')) {
        const code = part.slice(3, -3).trim();
        const isCopied = copiedBlocks.has(index);
        
        return (
          <div key={index} className="my-4 relative group">
            <div className="bg-muted/80 rounded-lg border border-border overflow-hidden shadow-sm">
              <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/60">
                <span className="text-xs font-semibold text-foreground">Код</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 w-6 p-0 opacity-70 group-hover:opacity-100 transition-opacity hover:bg-accent"
                  onClick={() => copyToClipboard(code, index)}
                >
                  {isCopied ? (
                    <Check className="h-3 w-3 text-primary" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </Button>
              </div>
              <pre className="p-4 overflow-x-auto text-sm bg-card/50">
                <code className="text-foreground font-mono leading-relaxed">{code}</code>
              </pre>
            </div>
          </div>
        );
      } else {
        // Parse headings and quoted text in regular text blocks
        const lines = part.split('\n');
        const processedLines = lines.map((line, lineIndex) => {
          if (line.trim().startsWith('~')) {
            const headingText = line.trim().slice(1).trim();
            return (
              <h3 key={`${index}-${lineIndex}`} className="text-xl font-bold text-primary mt-6 mb-3 first:mt-2 border-b border-primary/30 pb-1">
                {headingText}
              </h3>
            );
          } else {
            return line;
          }
        });
        
        // Group consecutive text lines together
        const groupedContent = [];
        let currentTextGroup = [];
        
        processedLines.forEach((line, lineIndex) => {
          if (typeof line === 'string') {
            currentTextGroup.push(line);
          } else {
            // It's a heading - flush current text group first
            if (currentTextGroup.length > 0) {
              groupedContent.push(
                <div key={`text-${index}-${groupedContent.length}`} className="whitespace-pre-wrap text-sm text-foreground leading-relaxed">
                  {parseQuotedText(currentTextGroup.join('\n'))}
                </div>
              );
              currentTextGroup = [];
            }
            groupedContent.push(line);
          }
        });
        
        // Flush remaining text
        if (currentTextGroup.length > 0) {
          groupedContent.push(
            <div key={`text-${index}-${groupedContent.length}`} className="whitespace-pre-wrap text-sm text-foreground leading-relaxed">
              {parseQuotedText(currentTextGroup.join('\n'))}
            </div>
          );
        }
        
        return (
          <div key={index} className="space-y-1">
            {groupedContent}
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