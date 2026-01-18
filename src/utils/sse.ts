/**
 * Robust SSE parser with buffering.
 * Handles cases where data: lines are split across chunks.
 */
export interface SSEEvent {
  type: string;
  [key: string]: unknown;
}

export interface SSEParserCallbacks {
  onEvent: (event: SSEEvent) => void;
  onError?: (error: Error) => void;
  onDone?: () => void;
}

/**
 * Creates a buffered SSE parser that properly handles split lines.
 */
export function createSSEParser(callbacks: SSEParserCallbacks) {
  let buffer = '';
  const decoder = new TextDecoder();

  return {
    /**
     * Feed a chunk from the stream reader.
     * Call this for each chunk received from reader.read().
     */
    feed(value: Uint8Array) {
      buffer += decoder.decode(value, { stream: true });
      
      // Split by newlines, but keep incomplete last line in buffer
      const lines = buffer.split(/\r?\n/);
      
      // Last element may be incomplete - keep it in buffer
      buffer = lines.pop() || '';
      
      for (const line of lines) {
        this.processLine(line);
      }
    },

    /**
     * Process a complete line.
     */
    processLine(line: string) {
      if (!line.startsWith('data: ')) return;
      
      const jsonStr = line.slice(6).trim();
      if (jsonStr === '[DONE]') {
        callbacks.onDone?.();
        return;
      }
      if (jsonStr === '') return;

      try {
        const event = JSON.parse(jsonStr) as SSEEvent;
        callbacks.onEvent(event);
      } catch (e) {
        // Log parse errors for debugging
        console.debug('[SSE] Parse error for line:', jsonStr.substring(0, 100), e);
        callbacks.onError?.(e as Error);
      }
    },

    /**
     * Flush remaining buffer (call when stream ends).
     */
    flush() {
      if (buffer.trim()) {
        this.processLine(buffer);
      }
      buffer = '';
    },

    /**
     * Reset the parser state.
     */
    reset() {
      buffer = '';
    }
  };
}

/**
 * Helper to read an entire SSE stream with proper buffering.
 */
export async function readSSEStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  callbacks: SSEParserCallbacks
): Promise<void> {
  const parser = createSSEParser(callbacks);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.feed(value);
    }
    parser.flush();
  } finally {
    parser.reset();
  }
}
