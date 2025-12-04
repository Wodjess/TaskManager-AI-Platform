import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import Index from "./pages/Index";
import KPI from "./pages/KPI";
import AdminKPI from "./pages/AdminKPI";
import AdminDocumentation from "./pages/AdminDocumentation";
import Auth from "./pages/Auth";
import Tests from "./pages/Tests";
import TasksKnowledge from "./pages/TasksKnowledge";
import NotFound from "./pages/NotFound";

const queryClient = new QueryClient();

const DomainGuard = ({ children }: { children: React.ReactNode }) => {
  const hostname = window.location.hostname;

  // Блокируем доступ через lovable.app
  if (hostname.includes("lovable.app")) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center space-y-4 p-8">
          <h1 className="text-4xl font-bold text-foreground">Доступ ограничен</h1>
          <p className="text-muted-foreground">Пожалуйста, используйте официальный домен</p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};

const App = () => (
  <DomainGuard>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Index />} />
            <Route path="/kpi" element={<KPI />} />
            <Route path="/knowledge" element={<TasksKnowledge />} />
            <Route path="/tests" element={<Tests />} />
            <Route path="/admin/kpi" element={<AdminKPI />} />
            <Route path="/admin/documentation" element={<AdminDocumentation />} />
            <Route path="/auth" element={<Auth />} />
            {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </DomainGuard>
);

export default App;
