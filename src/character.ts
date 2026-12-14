import type { Snapshot } from './types';

export type Pose = 'idle' | 'online' | 'checking' | 'connecting' | 'offline' | 'recovering' | 'waiting' | 'paused' | 'sleep' | 'failed';
export type Scene = Pose | 'welcome' | 'success' | 'restored' | 'letter' | 'notes';
export type Gesture = 'wave' | 'wink' | 'wag';

export function poseFor({ recovery, connection }: Pick<Snapshot, 'recovery' | 'connection'>): Pose {
  if (connection.recoveryPhase === 'reconnecting' || recovery === 'reconnecting') return 'recovering';
  if (recovery === 'waiting-wire' || recovery === 'waiting-address') return 'waiting';
  if (recovery === 'quiet') return 'sleep';
  if (connection.status === 'error' && !connection.awaitingConfirmation) return 'failed';
  if (connection.status === 'connecting') return 'connecting';
  if (connection.status === 'checking' || connection.awaitingConfirmation || recovery === 'checking') return 'checking';
  if (recovery === 'paused' || connection.reconnectPaused) return 'paused';
  if (connection.status === 'connected') return 'online';
  return connection.status === 'idle' && connection.checkedAt ? 'offline' : 'idle';
}

// Keep the last confirmed state through status probes. A repeated online snapshot
// or a foreground refresh must never celebrate a second time.
export function arrival(previous: Pose | undefined, next: Pose): Scene | undefined {
  if (!previous) return ['idle', 'online', 'offline'].includes(next) ? 'welcome' : undefined;
  if (next !== 'online') return;
  if (previous === 'recovering') return 'restored';
  if (previous === 'connecting' || previous === 'offline') return 'success';
}

export const interactive = (scene: Scene) => ['online','offline','idle'].includes(scene);
