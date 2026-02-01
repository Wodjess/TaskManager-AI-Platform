

# План: Экран загрузки SwiftTask

## Текущее состояние

Сейчас при загрузке показывается простой spinner:

```
┌─────────────────────────────────────┐
│                                     │
│              ⟳ (spinner)            │
│            Загрузка...              │
│                                     │
└─────────────────────────────────────┘
```

## Предлагаемый дизайн

Брендированный экран загрузки с анимацией:

```
┌─────────────────────────────────────┐
│                                     │
│                                     │
│            SwiftTask                │
│              (лого)                 │
│                                     │
│    Подождите, идёт загрузка         │
│       вашего пространства...        │
│                                     │
│          ════════════════           │
│          (progress bar)             │
│                                     │
└─────────────────────────────────────┘
```

---

## Изменения

### 1. Создать компонент LoadingScreen

**Файл:** `src/components/LoadingScreen.tsx`

Отдельный компонент для экрана загрузки с:
- Название "SwiftTask" крупным шрифтом
- Текст "Подождите, идёт загрузка вашего пространства..."
- Плавная анимация появления (fade-in)
- Анимированный progress bar или пульсирующий индикатор

### 2. Обновить Index.tsx

Заменить текущий блок загрузки на новый компонент.

### 3. Добавить начальную загрузку в index.html (опционально)

Для самого первого открытия (до загрузки React) можно добавить статичный экран загрузки в HTML, который исчезнет после монтирования приложения.

---

## Техническая реализация

### Компонент LoadingScreen

```typescript
const LoadingScreen = () => {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background">
      <div className="text-center space-y-6 animate-fade-in">
        {/* Logo / Brand Name */}
        <h1 className="text-4xl font-bold tracking-tight">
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
```

### CSS анимации (index.css)

```css
@keyframes loading-bar {
  0% { width: 0%; margin-left: 0; }
  50% { width: 50%; margin-left: 25%; }
  100% { width: 0%; margin-left: 100%; }
}

.animate-loading-bar {
  animation: loading-bar 1.5s ease-in-out infinite;
}

@keyframes fade-in {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}

.animate-fade-in {
  animation: fade-in 0.5s ease-out forwards;
}
```

### Начальная загрузка в index.html

Добавить в `<body>` перед `<div id="root">`:

```html
<div id="initial-loader" style="...">
  <div>SwiftTask</div>
  <div>Подождите, идёт загрузка вашего пространства...</div>
</div>

<script>
  // Remove initial loader when React mounts
  window.addEventListener('load', () => {
    const loader = document.getElementById('initial-loader');
    if (loader) {
      loader.style.opacity = '0';
      setTimeout(() => loader.remove(), 300);
    }
  });
</script>
```

---

## Сводка изменений

| Файл | Изменение |
|------|-----------|
| `src/components/LoadingScreen.tsx` | Создать новый компонент экрана загрузки |
| `src/pages/Index.tsx` | Заменить текущий spinner на LoadingScreen |
| `src/index.css` | Добавить анимации для loading bar и fade-in |
| `index.html` | Добавить начальный loader для первой загрузки |

---

## Результат

- При первом открытии (до загрузки React) показывается брендированный экран
- После загрузки React показывается анимированный компонент
- Плавные переходы между состояниями
- Профессиональный вид и улучшенный UX

