import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CharacterMode, Snapshot } from './types';
import { arrival, interactive, poseFor } from './character';
import type { Pose, Scene, Gesture } from './character';

// Run once per renderer, not per tab. Only user-visible, stable state edges produce one-shots.
export function useDinosaur(snapshot: Snapshot | null, overview: boolean, welcomed = false) {
  const pose = snapshot ? poseFor(snapshot) : 'idle';
  const mode = snapshot?.preferences.characterMode;
  const [scene, setScene] = useState<Scene>('idle');
  const previous = useRef<Pose | undefined>(undefined);
  const [visible, setVisible] = useState(!document.hidden);
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [focused, setFocused] = useState(document.hasFocus());
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      setVisible(!document.hidden);
      setFocused(document.hasFocus());
      setReduced(query.matches);
    };
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    query.addEventListener('change', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      query.removeEventListener('change', update);
    };
  }, []);
  const motion = visible && !reduced && !snapshot?.preferences.reducedMotion && mode !== 'off' && mode !== 'static';
  useLayoutEffect(() => {
    document.documentElement.dataset.activity = visible ? focused ? 'active' : 'blur' : 'hidden';
  }, [visible, focused]);
  useEffect(() => {
    if (!mode) return;
    const last = previous.current;
    if (pose !== 'checking' && !(last === 'recovering' && pose === 'connecting')) previous.current = pose;
    if (pose === 'checking' && overview && motion) {
      const timer = window.setTimeout(() => setScene('checking'), 480);
      return () => window.clearTimeout(timer);
    }
    const oneShot = motion && overview ? arrival(last, pose) : undefined;
    if (welcomed && oneShot === 'welcome') { setScene(pose); return; }
    setScene(oneShot ?? pose);
    if (oneShot) {
      const timer = window.setTimeout(() => setScene(pose), oneShot === 'welcome' ? 1350 : 650);
      return () => window.clearTimeout(timer);
    }
  }, [pose, overview, motion, mode, welcomed]);
  return { scene, motion };
}

interface Props {
  scene: Scene;
  mode: CharacterMode;
  motion: boolean;
  preview?: boolean;
}

export function Dinosaur({ scene, mode, motion, preview = false }: Props) {
  const [gesture, setGesture] = useState<Gesture>();
  const [look, setLook] = useState(0);
  const play = motion && (preview || mode === 'expressive') && interactive(scene);
  useEffect(() => {
    if (!play) { setGesture(undefined); setLook(0); }
    if (!gesture) return;
    const timer = window.setTimeout(() => setGesture(undefined), 1050);
    return () => window.clearTimeout(timer);
  }, [gesture, play]);
  if (mode === 'off') return null;
  const resting = scene === 'sleep';
  const curious = ['checking','waiting','offline'].includes(scene);
  const happy = scene === 'success' || scene === 'restored';
  const asleep = resting || happy;
  const body = <svg viewBox="0 0 156 146" className="dino" aria-hidden="true" focusable="false">
    <ellipse cx="77" cy="133" rx="53" ry="7" fill="#15325e" opacity=".13"/>
    <g className="dino-jump" fill="#f6fff9" stroke="#416577" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
      <g className="dino-tail">
        <path d="M40 102Q27 102 15 87Q11 85 12 99Q14 126 59 127L70 100Z"/>
        <path d="M21 94Q27 83 35 98Q43 84 49 101" fill="var(--spines)" strokeWidth="2"/>
      </g>
      <path d="M79 118q16-16 25 1q14 4 7 13H84Z" fill="#d4edeb"/>
      <path d="M38 97Q21 88 39 80Q20 68 46 65L66 90Z" fill="var(--spines)"/>
      <path d="M43 71Q35 91 40 107Q45 130 79 128Q118 127 100 78Z"/>
      <path d="M67 121Q65 95 89 86Q105 97 100 115Q97 126 77 126Z" stroke="none" fill="#cfece6"/>
      <path d="M54 112Q44 117 49 132H74Q81 121 68 120" />
      <g className="dino-head">
        <path d="M47 77Q19 65 32 56L40 52Q19 28 48 33Q42 13 62 22Q73 4 86 26L65 68Z" fill="var(--spines)"/>
        <path d="M43 82Q33 64 44 41Q53 21 77 23Q100 23 108 48Q139 47 144 66Q151 91 112 92L95 91Q79 98 58 91Q47 88 43 82Z"/>
        <ellipse cx="70" cy="69" rx="10" ry="5.5" fill="#ffb7a4" stroke="none"/>
        <circle cx="129" cy="60" r="3" fill="#23635a" stroke="none"/>
        {asleep ? <path d={happy ? 'M75 57q6-10 13 0' : 'M75 57q7 6 13 0'} fill="none" strokeWidth="3"/> :
          <g transform={'translate('+look+' 0)'}>
            <g className="dino-eye" stroke="none"><ellipse cx="82" cy="54" rx="5.8" ry="8.2" fill="#123f40"/><circle cx="84" cy="51.5" r="2.1" fill="white"/></g>
          </g>}
        {scene === 'failed' && <path d="M74 39L88 43" strokeWidth="3.4"/>}
        {curious ? <ellipse cx="103" cy="74" rx="4" ry="3.5" fill="#315565"/> :
          <path d={scene === 'failed' ? 'M94 78q7-8 17-1' : 'M94 72q8 11 21 2'} fill="none" stroke="#144644" strokeWidth="3.7"/>}
        {resting ? <text x="108" y="30" stroke="none" fill="var(--wave)" fontSize="18" fontWeight="700">z Z</text> :
          <g className="dino-wifi" fill="none" stroke="var(--wave)" strokeWidth="4.7">
            <path d="M101 9Q125 5 136 26"/><path d="M105 20Q119 17 125 30"/><circle cx="112" cy="31" r="3" stroke="none" fill="var(--wave)"/>
          </g>}
      </g>
      {scene === 'letter' && <g transform="rotate(9 101 104)"><rect x="76" y="88" width="52" height="33" rx="5"/><path d="M78 91l24 17 24-17" fill="#c4dcff"/></g>}
      {scene === 'notes' && <g><path d="M89 116l17-20" strokeWidth="6"/><circle cx="115" cy="85" r="16" fill="#d7edff" fillOpacity=".6" strokeWidth="4"/><path d="M108 82q2-6 9-6"/></g>}
      <path className="dino-paw" d="M65 98Q80 109 86 102Q95 104 88 113Q72 124 59 108"/>
    </g>
    {happy && <path className="dino-star" d="M21 19l4 10 9 4-9 3-4 11-4-11-10-3 10-4ZM134 93l3 8 9 3-9 3-3 9-3-9-8-3 8-3Z" fill="#ffd563" stroke="#fff0b4" strokeWidth="2"/>}
  </svg>;
  const props = { className:'dino-wrap', 'data-scene':scene, 'data-mode':mode, 'data-gesture':play ? gesture : undefined, 'data-animate':motion };
  return play ? <button type="button" {...props} aria-label="和小恐龙打招呼" onPointerMove={e => {
    const bounds = e.currentTarget.getBoundingClientRect();
    setLook(e.clientX < bounds.left + bounds.width / 2 ? -2 : 2);
  }} onPointerLeave={() => setLook(0)} onClick={() => {
    const choices: Gesture[] = ['wave','wag','wink'];
    if (!gesture) setGesture(choices[Math.floor(Math.random()*choices.length)]);
  }}>{body}</button> : <span {...props}>{body}</span>;
}
