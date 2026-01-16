import { useState, useMemo, useRef, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Copy, Check } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';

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
  const [copiedBlocks, setCopiedBlocks] = useState<Set<string>>(new Set());
  const checkboxIndexRef = useRef(0);

  // Reset checkbox counter on each render
  useEffect(() => {
    checkboxIndexRef.current = 0;
  });

  const copyToClipboard = async (text: string, blockId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBlocks(prev => new Set(prev).add(blockId));
      setTimeout(() => {
        setCopiedBlocks(prev => {
          const newSet = new Set(prev);
          newSet.delete(blockId);
          return newSet;
        });
      }, 2000);
    } catch (err) {
      console.error('Failed to copy text: ', err);
    }
  };

  // Preprocess custom syntax to standard Markdown
  const processedContent = useMemo(() => {
    let processed = description;
    
    // ~ at start of line → ## (heading)
    processed = processed.replace(/^~\s*(.+)$/gm, '## $1');
    
    return processed;
  }, [description]);

  return (
    <div className={cn("prose prose-sm dark:prose-invert max-w-none", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ node, className, children, ...props }) => {
            const match = /language-(\w+)/.exec(className || '');
            const isInline = !match && !String(children).includes('\n');
            const codeString = String(children).replace(/\n$/, '');
            const blockId = `code-${codeString.slice(0, 20)}`;
            const isCopied = copiedBlocks.has(blockId);
            
            if (isInline) {
              return (
                <span className="inline-block bg-primary/10 text-primary px-1.5 py-0.5 rounded font-medium font-mono text-xs mx-0.5">
                  {children}
                </span>
              );
            }
            
            return (
              <div className="my-4 relative group not-prose">
                <div className="bg-muted/80 rounded-lg border border-border overflow-hidden shadow-sm">
                  <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/60">
                    <span className="text-xs font-semibold text-foreground">
                      {match ? match[1] : 'Код'}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0 opacity-70 group-hover:opacity-100 transition-opacity hover:bg-accent"
                      onClick={() => copyToClipboard(codeString, blockId)}
                    >
                      {isCopied ? (
                        <Check className="h-3 w-3 text-primary" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </Button>
                  </div>
                  {match ? (
                    <SyntaxHighlighter
                      style={oneDark}
                      language={match[1]}
                      PreTag="div"
                      customStyle={{
                        margin: 0,
                        padding: '1rem',
                        background: 'transparent',
                        fontSize: '0.875rem',
                      }}
                    >
                      {codeString}
                    </SyntaxHighlighter>
                  ) : (
                    <pre className="p-4 overflow-x-auto text-sm bg-card/50">
                      <code className="text-foreground font-mono leading-relaxed">{codeString}</code>
                    </pre>
                  )}
                </div>
              </div>
            );
          },
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:underline"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto my-4 not-prose">
              <table className="min-w-full border-collapse border border-border rounded-lg overflow-hidden">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-muted/50">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="border border-border px-4 py-2 text-left font-semibold text-foreground">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border border-border px-4 py-2 text-muted-foreground">
              {children}
            </td>
          ),
          blockquote: ({ children }) => (
            <blockquote className="border-l-4 border-primary/50 pl-4 italic text-muted-foreground my-4">
              {children}
            </blockquote>
          ),
          ul: ({ children }) => (
            <ul className="list-disc list-inside space-y-1 my-2 text-muted-foreground">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal list-inside space-y-1 my-2 text-muted-foreground">
              {children}
            </ol>
          ),
          li: ({ children, node }) => {
            // Check if this is a task list item (has checkbox)
            const hasCheckbox = node?.children?.some(
              (child: any) => child.type === 'element' && child.tagName === 'input'
            );
            
            if (hasCheckbox) {
              // Find the checkbox child to check its state
              const checkboxChild = node?.children?.find(
                (child: any) => child.type === 'element' && child.tagName === 'input'
              ) as any;
              const isChecked = checkboxChild?.properties?.checked;
              
              return (
                <li className="list-none flex items-center gap-2 text-sm text-muted-foreground">
                  <span className={cn(isChecked && "line-through opacity-60")}>
                    {children}
                  </span>
                </li>
              );
            }
            
            return <li className="text-sm text-muted-foreground">{children}</li>;
          },
          input: ({ checked, ...props }) => {
            const currentIndex = checkboxIndexRef.current++;
            const isChecked = !!checked;
            
            return (
              <Checkbox
                checked={isChecked}
                disabled={!isInteractive}
                onCheckedChange={(newChecked) => {
                  if (onCheckboxChange) {
                    onCheckboxChange(currentIndex, !!newChecked);
                  }
                }}
                className="h-4 w-4 shrink-0 [&_svg]:h-3 [&_svg]:w-3"
              />
            );
          },
          hr: () => <hr className="my-4 border-border" />,
          p: ({ children }) => (
            <p className="text-sm text-muted-foreground leading-relaxed my-2">
              {children}
            </p>
          ),
          h1: ({ children }) => (
            <h1 className="text-2xl font-bold text-foreground mt-6 mb-3 first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-xl font-semibold text-foreground mt-5 mb-2 first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-lg font-semibold text-foreground mt-4 mb-2 first:mt-0">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="text-base font-semibold text-foreground mt-3 mb-1 first:mt-0">
              {children}
            </h4>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-foreground">{children}</strong>
          ),
          em: ({ children }) => (
            <em className="italic">{children}</em>
          ),
        }}
      >
        {processedContent}
      </ReactMarkdown>
    </div>
  );
};

export default TaskDescription;
