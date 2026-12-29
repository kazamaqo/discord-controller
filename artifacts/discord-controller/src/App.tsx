import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import Login from "@/pages/login";
import Dashboard from "@/pages/dashboard";
import AboutKiwi from "@/pages/about-kiwi";
import { ErrorBoundary } from "@/components/error-boundary";

const queryClient = new QueryClient();

function Router() {
  return (
    <Switch>
      <Route path="/" component={AboutKiwi} />
      <Route path="/about" component={AboutKiwi} />
      <Route path="/login" component={Login} />
      <Route path="/dashboard/:accountId" component={Dashboard} />
      <Route path="/dashboard" component={Dashboard} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <div className="dark min-h-screen bg-background text-foreground">
            <ErrorBoundary>
              <Router />
            </ErrorBoundary>
          </div>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
