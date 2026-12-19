import type { Snapshot } from './types';

export type Pose = 'idle' | 'online' | 'checking' | 'connecting' | 'offline' | 'recovering' | 'waiting' | 'paused' | 'sleep' | 'failed';
export type Scene = Pose | 'welcome' | 'success' | 'restored' | 'letter' | 'notes';
export type Gesture = 'tilt' | 'hop' | 'wag' | 'stir';

export function poseFor({ recovery, connection, deviceLimit, dormReadiness }: Pick<Snapshot, 'recovery' | 'connection' | 'deviceLimit' | 'dormReadiness'>): Pose {
  if (recovery === 'paused' || connection.reconnectPaused) return 'paused';
  if (connection.recoveryPhase === 'reconnecting' || recovery === 'reconnecting') return 'recovering';
  if (connection.status === 'connecting') return 'connecting';
  if (connection.status === 'connected') return 'online';
  if (recovery === 'quiet') return 'sleep';
  if (dormReadiness) return dormReadiness === 'unconfirmed' ? 'waiting' : 'checking';
  if (recovery === 'waiting-address') return 'waiting';
  if (deviceLimit?.active) {
    if (deviceLimit.phase === 'recovering') return 'recovering';
    return ['checking', 'verifying', 'releasing', 'confirming'].includes(deviceLimit.phase) ? 'checking' : 'waiting';
  }
  if (connection.status === 'error' && !connection.awaitingConfirmation) return 'failed';
  if (connection.status === 'checking' || connection.awaitingConfirmation || recovery === 'checking') return 'checking';
  return connection.status === 'idle' && connection.checkedAt ? 'offline' : 'idle';
}

// A probe or a login attempt can be part of the same recovery. Keep the
// mascot still until that attempt has a result, even if a probe takes a while.
export function recoveryPose(previous: Scene | undefined, next: Pose): Pose {
  return previous === 'recovering' && (next === 'checking' || next === 'connecting') ? 'recovering' : next;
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
