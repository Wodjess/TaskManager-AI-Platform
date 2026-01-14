import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Copy, Check } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

interface TaskDescriptionProps {
  description: string;
  className?: string;
  isInteractive?: boolean;
  onCheckboxChange?: (checkboxIndex: number, checked: boolean) => void;
}

const TaskDescription = ({ 
  description, 
  className,
  isInteractive = false,
  onCheckboxChange,
}: TaskDescriptionProps) => {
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

  // Helper function to parse quoted text and inline code
  const parseQuotedText = (text: string) => {
    // First split by inline code (single backticks), then by quoted text
    const parts = text.split(/(`[^`]+`)/g);
    return parts.map((part, partIndex) => {
      // Handle inline code with single backticks
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        const codeText = part.slice(1, -1);
        return (
          <span key={partIndex} className="inline-block bg-primary/10 text-primary px-1.5 py-0.5 rounded font-medium font-mono text-xs mx-0.5 my-0.5">
            {codeText}
          </span>
        );
      }
      // Handle quoted text with double quotes
      if (part.includes('"')) {
        const quoteParts = part.split(/(".*?")/g);
        return quoteParts.map((qPart, qIndex) => {
          if (qPart.startsWith('"') && qPart.endsWith('"') && qPart.length > 2) {
            const quotedText = qPart.slice(1, -1);
            return (
              <span key={`${partIndex}-${qIndex}`} className="inline-block bg-primary/10 text-primary px-1.5 py-0.5 rounded font-medium mx-0.5 my-0.5">
                {quotedText}
              </span>
            );
          }
          return qPart;
        });
      }
      return part;
    });
  };

  const parseDescription = (text: string) => {
    const parts = text.split(/(```[\s\S]*?```)/g);
    let globalCheckboxIndex = 0;
    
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
        // Parse headings, checkboxes and quoted text in regular text blocks
        const lines = part.split('\n');
        const processedLines = lines.map((line, lineIndex) => {
          // Handle checkbox lines: - [ ] or - [x]
          const checkboxMatch = line.match(/^(\s*)-\s*\[([ xX])\]\s*(.*)$/);
          if (checkboxMatch) {
            const indent = checkboxMatch[1];
            const isChecked = checkboxMatch[2].toLowerCase() === 'x';
            const checkboxText = checkboxMatch[3];
            const currentCheckboxIndex = globalCheckboxIndex++;
            
            return (
              <div 
                key={`checkbox-${index}-${lineIndex}`}
                className="flex items-center gap-2"
                style={{ paddingLeft: indent.length * 8 }}
              >
                <Checkbox
                  checked={isChecked}
                  disabled={!isInteractive}
                  onCheckedChange={(checked) => {
                    if (onCheckboxChange) {
                      onCheckboxChange(currentCheckboxIndex, !!checked);
                    }
                  }}
                  className="h-3.5 w-3.5 shrink-0 [&_svg]:h-3 [&_svg]:w-3"
                />
                <span className={cn(
                  "text-sm leading-relaxed",
                  isChecked ? "line-through text-muted-foreground/70" : "text-muted-foreground"
                )}>
                  {parseQuotedText(checkboxText)}
                </span>
              </div>
            );
          }

          // Handle markdown headers (###, ##, #)
          const markdownHeadingMatch = line.trim().match(/^(#{1,3})\s+(.+)$/);
          if (markdownHeadingMatch) {
            const headingText = markdownHeadingMatch[2];
            return (
              <h3 key={`${index}-${lineIndex}`} className="text-lg font-semibold text-foreground mt-4 mb-2 first:mt-0">
                {headingText}
              </h3>
            );
          }
          // Handle custom heading format (~)
          if (line.trim().startsWith('~')) {
            const headingText = line.trim().slice(1).trim();
            return (
              <h3 key={`${index}-${lineIndex}`} className="text-lg font-semibold text-foreground mt-4 mb-2 first:mt-0">
                {headingText}
              </h3>
            );
          } else {
            return line;
          }
        });
        
        // Group consecutive text lines together
        const groupedContent = [];
        let currentTextGroup: string[] = [];
        
        processedLines.forEach((line, lineIndex) => {
          if (typeof line === 'string') {
            currentTextGroup.push(line);
          } else {
            // It's a heading or checkbox - flush current text group first
            if (currentTextGroup.length > 0) {
              groupedContent.push(
                <div key={`text-${index}-${groupedContent.length}`} className="whitespace-pre-wrap text-sm text-muted-foreground leading-relaxed">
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
            <div key={`text-${index}-${groupedContent.length}`} className="whitespace-pre-wrap text-sm text-muted-foreground leading-relaxed">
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