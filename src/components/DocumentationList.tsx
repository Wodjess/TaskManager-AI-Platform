import { useState, useEffect, useImperativeHandle, forwardRef } from "react";
import { api } from "@/integrations/api/client";
import { Input } from "@/components/ui/input";
import { Search, FileText, Folder, ChevronRight, ChevronDown } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";

interface DocumentFile {
  file_path: string;
  content: string;
}

interface FolderStructure {
  [key: string]: {
    files: DocumentFile[];
    subfolders: FolderStructure;
  };
}

interface DocumentationListProps {
  onFileSelect?: (file: DocumentFile) => void;
  workspaceId?: string | null;
}

export interface DocumentationListRef {
  refresh: () => Promise<void>;
}

export const DocumentationList = forwardRef<DocumentationListRef, DocumentationListProps>(
  ({ onFileSelect, workspaceId }, ref) => {
    const [documents, setDocuments] = useState<DocumentFile[]>([]);
    const [searchQuery, setSearchQuery] = useState("");
    const [loading, setLoading] = useState(true);
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());

    useEffect(() => {
      if (workspaceId) {
        fetchDocuments();
      }
    }, [workspaceId]);

    useImperativeHandle(ref, () => ({
      refresh: fetchDocuments,
    }));

    const fetchDocuments = async () => {
      if (!workspaceId) {
        setDocuments([]);
        setLoading(false);
        return;
      }

      try {
        const data = await api.get<DocumentFile[]>(`/documentation/embeddings?workspace_id=${workspaceId}`);
        setDocuments(data || []);
      } catch (error) {
        console.error("Error fetching documents:", error);
      } finally {
        setLoading(false);
      }
    };

    const buildFolderStructure = (docs: DocumentFile[]): FolderStructure => {
      const structure: FolderStructure = {};

      docs.forEach((doc) => {
        const parts = doc.file_path.split("/");
        let current = structure;

        parts.forEach((part, index) => {
          if (index === parts.length - 1) {
            // Last part is the file
            if (!current["."]) {
              current["."] = { files: [], subfolders: {} };
            }
            current["."].files.push(doc);
          } else {
            // It's a folder
            if (!current[part]) {
              current[part] = { files: [], subfolders: {} };
            }
            current = current[part].subfolders;
          }
        });
      });

      return structure;
    };

    const filteredDocuments = documents.filter(
      (doc) =>
        doc.file_path.toLowerCase().includes(searchQuery.toLowerCase()) ||
        doc.content.toLowerCase().includes(searchQuery.toLowerCase()),
    );

    const folderStructure = buildFolderStructure(filteredDocuments);

    const toggleFolder = (path: string) => {
      setExpandedFolders((prev) => {
        const newSet = new Set(prev);
        if (newSet.has(path)) {
          newSet.delete(path);
        } else {
          newSet.add(path);
        }
        return newSet;
      });
    };

    const renderFolder = (
      name: string,
      content: { files: DocumentFile[]; subfolders: FolderStructure },
      path: string = "",
    ) => {
      const currentPath = path ? `${path}/${name}` : name;
      const isExpanded = expandedFolders.has(currentPath);
      const hasContent = content.files.length > 0 || Object.keys(content.subfolders).length > 0;

      if (!hasContent) return null;

      return (
        <div key={currentPath} className="space-y-1">
          {name !== "." && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => toggleFolder(currentPath)}
              className="w-full justify-start text-left font-normal px-2 h-8"
            >
              {isExpanded ? (
                <ChevronDown className="h-4 w-4 mr-1 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 mr-1 shrink-0" />
              )}
              <Folder className="h-4 w-4 mr-2 shrink-0 text-muted-foreground" />
              <span className="truncate">{name}</span>
            </Button>
          )}

          {(isExpanded || name === ".") && (
            <div className="ml-4 space-y-1">
              {/* Render subfolders */}
              {Object.entries(content.subfolders).map(([folderName, folderContent]) =>
                renderFolder(folderName, folderContent, currentPath),
              )}

              {/* Render files */}
              {content.files.map((file) => (
                <button
                  key={file.file_path}
                  className="w-full text-left px-2 py-1.5 rounded-md hover:bg-muted/50 transition-colors flex items-center gap-2 text-sm group"
                  onClick={() => onFileSelect?.(file)}
                  title={file.file_path}
                >
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                  <span className="truncate">{file.file_path.split("/").pop()}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      );
    };

    if (loading) {
      return (
        <div className="flex items-center justify-center h-full">
          <p className="text-muted-foreground text-sm">Загрузка...</p>
        </div>
      );
    }

    if (documents.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center h-full p-4 text-center">
          <FileText className="h-12 w-12 text-muted-foreground mb-2" />
          <p className="text-sm text-muted-foreground">Документация не проиндексирована</p>
          <p className="text-xs text-muted-foreground mt-1">Запустите индексацию для отображения файлов</p>
        </div>
      );
    }

    return (
      <div className="flex flex-col h-full">
        <div className="p-4 border-b">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Поиск в документации..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          <p className="text-xs text-muted-foreground mt-2">В базе: {filteredDocuments.length} файлов</p>
        </div>

        <ScrollArea className="flex-1 px-2">
          <div className="py-2 space-y-1">
            {Object.entries(folderStructure).map(([name, content]) => renderFolder(name, content))}
          </div>
        </ScrollArea>
      </div>
    );
  },
);

DocumentationList.displayName = "DocumentationList";
