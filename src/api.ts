import type { CampusAPI } from './types';

export const api = window.campus as CampusAPI;
export const errorMessage = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
