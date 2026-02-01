import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { Copy, Check, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useState, useMemo, useRef } from 'react';
import { cn } from '@/lib/utils';
import * as XLSX from 'xlsx';

interface MarkdownRendererProps {
  content: string;
  className?: string;
  isStreaming?: boolean;
}

const MarkdownRenderer = ({ content, className, isStreaming = false }: MarkdownRendererProps) => {
  const [copiedBlocks, setCopiedBlocks] = useState<Set<string>>(new Set());

  const copyToClipboard = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBlocks(prev => new Set(prev).add(id));
      setTimeout(() => {
        setCopiedBlocks(prev => {
          const newSet = new Set(prev);
          newSet.delete(id);
          return newSet;
        });
      }, 2000);
    } catch (err) {
      console.error('Failed to copy text:', err);
    }
  };

  // Process content for streaming: close unclosed code blocks
  const processedContent = useMemo(() => {
    let processed = content;
    
    // Count ``` occurrences - if odd, close the block
    const codeBlockCount = (processed.match(/```/g) || []).length;
    if (codeBlockCount % 2 !== 0) {
      processed += '\n```';
    }
    
    // Count unclosed inline code (backticks not in code blocks)
    // Simple heuristic: if single backticks are odd, add one
    const withoutCodeBlocks = processed.replace(/```[\s\S]*?```/g, '');
    const inlineCodeCount = (withoutCodeBlocks.match(/`/g) || []).length;
    if (inlineCodeCount % 2 !== 0) {
      processed += '`';
    }
    
    return processed;
  }, [content]);

  return (
    <div className={cn("text-sm leading-relaxed", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
      components={{
        // Code blocks with syntax highlighting and copy button
        code({ node, className: codeClassName, children, ...props }) {
          const match = /language-(\w+)/.exec(codeClassName || '');
          const codeString = String(children).replace(/\n$/, '');
          const blockId = `code-${codeString.slice(0, 30).replace(/\s/g, '-')}`;
          const isInline = !match && !codeString.includes('\n');
          
          if (!isInline) {
            const language = match ? match[1] : 'text';
            return (
              <div className="relative group my-4 not-prose">
                <div className="bg-muted/80 rounded-lg border border-border overflow-hidden shadow-sm">
                  <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/60">
                    <span className="text-xs font-semibold text-foreground capitalize">{language}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0 opacity-70 group-hover:opacity-100 transition-opacity hover:bg-accent"
                      onClick={() => copyToClipboard(codeString, blockId)}
                    >
                      {copiedBlocks.has(blockId) ? (
                        <Check className="h-3 w-3 text-primary" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </Button>
                  </div>
                  <SyntaxHighlighter
                    style={oneDark}
                    language={language}
                    PreTag="div"
                    customStyle={{
                      margin: 0,
                      padding: '1rem',
                      background: 'transparent',
                      fontSize: '0.875rem',
                    }}
                    codeTagProps={{
                      style: {
                        background: 'transparent',
                      }
                    }}
                    wrapLines={true}
                    lineProps={{
                      style: { background: 'transparent' }
                    }}
                    className="[&_span]:!bg-transparent"
                  >
                    {codeString}
                  </SyntaxHighlighter>
                </div>
              </div>
            );
          }
          
          // Inline code
          return (
            <code className="bg-primary/10 text-primary px-1.5 py-0.5 rounded font-mono text-sm" {...props}>
              {children}
            </code>
          );
        },
        
        // Links open in new tab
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
        
        // Tables with proper styling and download button
        table: ({ children }) => {
          const tableRef = useRef<HTMLTableElement>(null);
          const [isHovered, setIsHovered] = useState(false);
          
          const downloadAsExcel = () => {
            if (!tableRef.current) return;
            
            const workbook = XLSX.utils.table_to_book(tableRef.current, { sheet: 'Sheet1' });
            XLSX.writeFile(workbook, 'table.xlsx');
          };
          
          return (
            <div 
              className="relative overflow-x-auto my-4 not-prose group"
              onMouseEnter={() => setIsHovered(true)}
              onMouseLeave={() => setIsHovered(false)}
            >
              <Button
                size="sm"
                variant="secondary"
                className={cn(
                  "absolute right-2 top-2 h-7 px-2 gap-1.5 text-xs transition-opacity z-10",
                  isHovered ? "opacity-100" : "opacity-0"
                )}
                onClick={downloadAsExcel}
              >
                <Download className="h-3.5 w-3.5" />
                Excel
              </Button>
              <table ref={tableRef} className="min-w-full border-collapse border border-border text-sm">
                {children}
              </table>
            </div>
          );
        },
        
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
        
        // Blockquotes
        blockquote: ({ children }) => (
          <blockquote className="border-l-4 border-primary/50 pl-4 italic text-muted-foreground my-4">
            {children}
          </blockquote>
        ),
        
        // Lists
        ul: ({ children }) => (
          <ul className="list-disc list-outside ml-4 space-y-1 my-2 text-muted-foreground">
            {children}
          </ul>
        ),
        
        ol: ({ children }) => (
          <ol className="list-decimal list-outside ml-4 space-y-1 my-2 text-muted-foreground">
            {children}
          </ol>
        ),
        
        li: ({ children }) => (
          <li className="text-muted-foreground leading-relaxed">{children}</li>
        ),
        
        // Horizontal rule
        hr: () => <hr className="my-6 border-border" />,
        
        // Task list items (GFM)
        input: ({ checked, ...props }) => (
          <input 
            type="checkbox" 
            checked={checked} 
            disabled 
            className="mr-2 accent-primary"
            {...props}
          />
        ),
        
        // Paragraphs styling
        p: ({ children }) => {
          return (
            <p className="mb-2 last:mb-0">
              {children}
            </p>
          );
        },
      }}
      >
        {processedContent}
      </ReactMarkdown>
    </div>
  );
};

export default MarkdownRenderer;
