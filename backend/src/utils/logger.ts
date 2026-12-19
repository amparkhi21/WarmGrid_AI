import type { Environment } from '../config/env';

type LogFields = Record<string, string | number>;

export interface Logger {
  info: (event: string, fields: LogFields) => void;
  error: (event: string, fields: LogFields) => void;
}

export function createLogger(level: Environment['LOG_LEVEL']): Logger {
  return {
    info(event, fields) {
      if (level === 'info') console.info(JSON.stringify({ event, ...fields }));
    },
    error(event, fields) {
      if (level !== 'silent') console.error(JSON.stringify({ event, ...fields }));
    },
  };
}
