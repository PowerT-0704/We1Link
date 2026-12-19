import type { CSSProperties } from 'react';
import { Monitor, ShieldCheck, Wifi } from 'lucide-react';
import type { InteractionEffects } from './types';
import './signal.css';

// Sample a full circle at either density. The CSS radius follows the theme's hub.
function ring(count: number) {
  return Array.from({ length:count }, (_, i) => ({
    '--angle': (360 * i / count + (count === 12 ? 13 : 2) + (i % 3 - 1) * 1.5) + 'deg',
    '--reach': (i * 7 % 9 - 4) + 'px',
    '--lag': (95 + i * 31 % 68) + 'ms',
  } as CSSProperties));
}

const sparks = { light:ring(12), enhanced:ring(20) };

interface Props {
  connected: boolean;
  arrival?: 'success' | 'restored';
  effects: InteractionEffects;
}

export function SignalArtwork({ connected, arrival, effects }: Props) {
  return <div className={`signal-art ${connected ? 'online' : ''}`} aria-hidden="true">
    <div className="signal-orbit orbit-one" /><div className="signal-orbit orbit-two" /><div className="signal-orbit orbit-three" />
    <div className="signal-core"><Wifi size={52} strokeWidth={1.7} /></div>
    <div className="signal-bubble bubble-one"><Monitor size={19} /></div>
    <div className="signal-bubble bubble-two"><ShieldCheck className="signal-shield" size={19} /></div>
    <span className="orbit-dot dot-one" /><span className="orbit-dot dot-two" />
    {arrival === 'success' && effects !== 'off' && <div className="signal-burst">
      {sparks[effects].map((style, i) => <i key={i} style={style}/>)}
    </div>}
  </div>;
}
