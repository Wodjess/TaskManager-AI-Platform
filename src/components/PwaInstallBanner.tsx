import { useEffect, useState } from "react";
import { Laptop, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { isStandaloneDisplayMode } from "@/utils/pwa";

const DISMISS_KEY = "pwa_install_banner_dismissed_v1";

const PwaInstallBanner = () => {
  const isMobile = useIsMobile();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (isMobile) {
      return;
    }

    if (isStandaloneDisplayMode()) {
      return;
    }

    if (localStorage.getItem(DISMISS_KEY) === "1") {
      return;
    }

    const handleBeforeInstall = (event: BeforeInstallPromptEvent) => {
      event.preventDefault();
      setDeferredPrompt(event);
      setIsVisible(true);
    };

    const handleInstalled = () => {
      setDeferredPrompt(null);
      setIsVisible(false);
      localStorage.removeItem(DISMISS_KEY);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, [isMobile]);

  const handleInstall = async () => {
    if (!deferredPrompt) {
      return;
    }

    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    setDeferredPrompt(null);
    setIsVisible(false);

    if (choice.outcome !== "accepted") {
      localStorage.setItem(DISMISS_KEY, "1");
    }
  };

  const handleDismiss = () => {
    setIsVisible(false);
    localStorage.setItem(DISMISS_KEY, "1");
  };

  if (!isVisible || !deferredPrompt) {
    return null;
  }

  return (
    <div className="border-b bg-card/95">
      <div className="container mx-auto px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border bg-background">
              <Laptop className="h-5 w-5 text-muted-foreground" />
            </div>
            <div>
              <div className="text-sm font-semibold text-foreground">
                Установите SwiftTask на рабочий стол
              </div>
              <div className="text-xs text-muted-foreground">
                Быстрый запуск, отдельное окно и уведомления без вкладок.
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" onClick={handleInstall}>
              Установить
            </Button>
            <Button size="sm" variant="ghost" onClick={handleDismiss}>
              Не сейчас
            </Button>
            <Button size="icon" variant="ghost" onClick={handleDismiss} aria-label="Скрыть">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PwaInstallBanner;
