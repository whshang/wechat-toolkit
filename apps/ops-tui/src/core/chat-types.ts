export type ChatMessage = {
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** Optional unique identifier for React key stabilization; falls back to index-based key when absent. */
  id?: string;
  /** Flag indicating this message is the active streaming placeholder. */
  isStreaming?: boolean;
};
