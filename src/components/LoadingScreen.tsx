const LoadingScreen = () => {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background">
      <div className="text-center space-y-6 animate-fade-in">
        {/* Logo / Brand Name */}
        <h1 className="text-4xl font-bold tracking-tight text-foreground">
          SwiftTask
        </h1>
        
        {/* Loading message */}
        <p className="text-muted-foreground text-lg">
          Подождите, идёт загрузка вашего пространства...
        </p>
        
        {/* Animated progress indicator */}
        <div className="w-48 h-1 bg-muted rounded-full overflow-hidden mx-auto">
          <div className="h-full bg-primary/60 rounded-full animate-loading-bar" />
        </div>
      </div>
    </div>
  );
};

export default LoadingScreen;
