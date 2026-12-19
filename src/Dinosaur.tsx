import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CharacterMode, InteractionEffects, Snapshot } from './types';
import { arrival, interactive, poseFor, recoveryPose } from './character';
import type { Pose, Scene, Gesture } from './character';

// Run once per renderer, not per tab. Only user-visible, stable state edges produce one-shots.
export function useDinosaur(snapshot: Snapshot | null, overview: boolean, welcomed = false, foreground: boolean | null = null) {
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
  // Electron can report a minimized window before Chromium updates document.hidden.
  const inFront = visible && focused && foreground !== false;
  const active = inFront && !reduced && !snapshot?.preferences.reducedMotion;
  const motion = active && mode !== 'off' && mode !== 'static';
  const effects = active ? snapshot?.preferences.interactionEffects ?? 'light' : 'off';
  const feedback = motion || effects !== 'off';
  useLayoutEffect(() => {
    document.documentElement.dataset.activity = inFront ? 'active' : visible ? 'blur' : 'hidden';
  }, [visible, inFront]);
  useEffect(() => {
    if (!mode) return;
    const last = previous.current;
    const next = recoveryPose(last, pose);
    if (next !== 'checking') previous.current = next;
    if (next === 'checking' && overview && motion) {
      const timer = window.setTimeout(() => setScene('checking'), 480);
      return () => window.clearTimeout(timer);
    }
    const oneShot = feedback && overview && !document.documentElement.hasAttribute('data-interacting')
      ? arrival(last, next) : undefined;
    if (welcomed && oneShot === 'welcome') { setScene(next); return; }
    setScene(oneShot ?? next);
    if (oneShot) {
      const finish = () => setScene(next);
      const timer = window.setTimeout(finish, oneShot === 'welcome' ? 1350 : 1000);
      // Discard an interrupted arrival instead of resuming a half-finished burst.
      const events = new AbortController();
      if (oneShot !== 'welcome') {
        for (const type of ['wheel','scroll','resize']) {
          window.addEventListener(type, finish, { capture:true, passive:true, once:true, signal:events.signal });
        }
      }
      return () => { window.clearTimeout(timer); events.abort(); };
    }
  }, [pose, overview, motion, mode, welcomed, feedback]);
  const current = recoveryPose(scene, pose);
  const signalScene = current === 'online' && (scene === 'success' || scene === 'restored') ? scene : current;
  return { scene: motion ? scene : current, motion, signalScene, effects };
}

interface Props {
  scene: Scene;
  mode: CharacterMode;
  motion: boolean;
  effects?: InteractionEffects;
  preview?: boolean;
}

export function Dinosaur({ scene, mode, motion, effects = 'off', preview = false }: Props) {
  const [gesture, setGesture] = useState<Gesture>();
  const [look, setLook] = useState(0);
  const resting = scene === 'sleep';
  const seated = scene === 'paused';
  const play = motion && (preview || mode === 'expressive') && (interactive(scene) || resting);
  useLayoutEffect(() => {
    setGesture(undefined);
    setLook(0);
  }, [scene, play]);
  useEffect(() => {
    if (!gesture) return;
    const timer = window.setTimeout(() => setGesture(undefined), 900);
    return () => window.clearTimeout(timer);
  }, [gesture]);
  if (mode === 'off') return null;
  const curious = ['checking','waiting','offline'].includes(scene);
  const celebrating = scene === 'success';
  const body = <svg viewBox="0 0 156 146" className="dino" aria-hidden="true" focusable="false">
    <ellipse cx="77" cy="133" rx={resting ? 67 : 53} ry="7" fill="#15325e" opacity=".13"/>
    <g className="dino-jump" fill="#f6fff9" stroke="#416577" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
      <g className="dino-tail">
        {resting || seated ? <>
          <path d="M52 111Q28 126 11 107Q6 103 9 116Q15 135 59 130L70 115Z"/>
          <path d="M17 112Q22 103 27 116Q34 104 39 116" fill="var(--spines)" strokeWidth="2"/>
        </> : <>
          <path d="M40 102Q27 102 15 87Q11 85 12 99Q14 126 59 127L70 100Z"/>
          <path d="M21 94Q27 83 35 98Q43 84 49 101" fill="var(--spines)" strokeWidth="2"/>
        </>}
      </g>
      <g className="dino-body">
        {resting ? <>
          <path d="M26 114Q13 101 30 99Q19 85 39 87Q36 75 57 84L66 109Z" fill="var(--spines)"/>
          <path d="M28 113Q30 85 60 85Q96 87 109 127Q33 144 28 113Z"/>
          <path d="M51 114Q36 119 45 132H71Q78 121 62 121"/>
        </> : seated ? <>
          <path d="M80 119Q94 101 103 119Q123 107 119 131H91Z" fill="#d4edeb"/>
          <path d="M36 111Q19 103 35 94Q22 84 44 78L65 101Z" fill="var(--spines)"/>
          <path d="M43 80Q14 133 64 132Q115 135 100 86Z"/>
          <path d="M60 122Q66 95 91 94Q107 116 94 127Q80 134 60 122Z" stroke="none" fill="#cfece6"/>
          <path d="M50 109Q28 120 46 132H89Q94 115 81 119L68 121Q68 110 60 110"/>
        </> : <>
          <path d="M79 118q16-16 25 1q14 4 7 13H84Z" fill="#d4edeb"/>
          <path d="M38 97Q21 88 39 80Q20 68 46 65L66 90Z" fill="var(--spines)"/>
          <path d="M43 71Q35 91 40 107Q45 130 79 128Q118 127 100 78Z"/>
          <path d="M67 121Q65 95 89 86Q105 97 100 115Q97 126 77 126Z" stroke="none" fill="#cfece6"/>
          <path d="M54 112Q44 117 49 132H74Q81 121 68 120"/>
        </>}
      </g>
      <g className="dino-head">
        <path d="M47 77Q19 65 32 56L40 52Q19 28 48 33Q42 13 62 22Q73 4 86 26L65 68Z" fill="var(--spines)"/>
        <path d="M43 82Q33 64 44 41Q53 21 77 23Q100 23 108 48Q139 47 144 66Q151 91 112 92L95 91Q79 98 58 91Q47 88 43 82Z"/>
        <ellipse cx="70" cy="69" rx="10" ry="5.5" fill="#ffb7a4" stroke="none"/>
        <circle cx="129" cy="60" r="3" fill="#23635a" stroke="none"/>
        {resting || celebrating ? <path d={celebrating ? 'M75 57q6-10 13 0' : 'M75 57q7 6 13 0'} fill="none" strokeWidth="3"/> :
          <g transform={'translate('+look+' 0)'}>
            <g className="dino-eye" stroke="none"><ellipse cx="82" cy="54" rx="5.8" ry="8.2" fill="#123f40"/><circle cx="84" cy="51.5" r="2.1" fill="white"/></g>
          </g>}
        {scene === 'restored' && <path className="dino-smile" d="M75 57q6-10 13 0" fill="none" strokeWidth="3"/>}
        {scene === 'failed' && <path d="M74 39L88 43" strokeWidth="3.4"/>}
        {resting || seated ? <path d="M96 75q6 5 14 0" fill="none" stroke="#144644" strokeWidth="3.2"/> :
          curious ? <ellipse cx="103" cy="74" rx="4" ry="3.5" fill="#315565"/> :
          <path d={scene === 'failed' ? 'M94 78q7-8 17-1' : 'M94 72q8 11 21 2'} fill="none" stroke="#144644" strokeWidth="3.7"/>}
        {!resting && !seated && <g className="dino-wifi" fill="none" stroke="var(--wave)" strokeWidth="4.7">
          <path className="dino-wifi-outer" pathLength="1" d="M101 9Q125 5 136 26"/>
          <path className="dino-wifi-inner" pathLength="1" d="M105 20Q119 17 125 30"/>
          <circle cx="112" cy="31" r="3" stroke="none" fill="var(--wave)"/>
        </g>}
      </g>
      {scene === 'letter' && <g transform="rotate(9 101 104)"><rect x="76" y="88" width="52" height="33" rx="5"/><path d="M78 91l24 17 24-17" fill="#c4dcff"/></g>}
      {scene === 'notes' && <g><path d="M89 116l17-20" strokeWidth="6"/><circle cx="115" cy="85" r="16" fill="#d7edff" fillOpacity=".6" strokeWidth="4"/><path d="M108 82q2-6 9-6"/></g>}
      <path className="dino-paw" d={resting ? 'M74 125Q89 119 97 125Q102 130 96 133H74Q67 131 74 125Z' :
        seated ? 'M63 102Q69 110 82 110Q93 119 79 120Q62 119 58 108' : 'M65 98Q80 109 86 102Q95 104 88 113Q72 124 59 108'}/>
    </g>
    {resting && <g className="dino-sleep-z" fill="var(--wave)" fontWeight="800">
      <text x="114" y="61" fontSize="23">Z</text><text x="114" y="61" fontSize="23">Z</text>
    </g>}
    {seated && <path d="M114 30v15m10-15v15" stroke="var(--wave)" strokeWidth="6" strokeLinecap="round"/>}
    {play && gesture === 'wag' && !preview && effects !== 'off' && <g className="dino-tail-sparks" fill="var(--spark)">
      <path d="M14 82l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z"/>
      <circle cx="15" cy="91" r="3.6" fill="var(--glint)"/>
      <circle cx="14" cy="92" r="3"/>
      {effects === 'enhanced' && <>
        <path d="M15 85l2 4 4 2-4 2-2 4-2-4-4-2 4-2Z" fill="var(--glint)"/>
        <circle cx="15" cy="91" r="2.6"/>
      </>}
    </g>}
    {celebrating && <path className="dino-star" d="M21 19l4 10 9 4-9 3-4 11-4-11-10-3 10-4ZM134 93l3 8 9 3-9 3-3 9-3-9-8-3 8-3Z" fill="#ffd563" stroke="#fff0b4" strokeWidth="2"/>}
  </svg>;
  const props = { className:'dino-wrap', 'data-scene':scene, 'data-mode':mode, 'data-gesture':play ? gesture : undefined, 'data-animate':motion };
  return play ? <button type="button" {...props} aria-label={resting ? '轻轻拍拍熟睡的小恐龙' : '和小恐龙打招呼'} onPointerMove={e => {
    if (resting || document.documentElement.hasAttribute('data-interacting')) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    setLook(e.clientX < bounds.left + bounds.width / 2 ? -2 : 2);
  }} onPointerLeave={() => setLook(0)} onClick={e => {
    if (document.documentElement.hasAttribute('data-interacting')) return;
    if (resting) return setGesture('stir');
    if (!e.detail) return setGesture('tilt');
    // Keep the touch targets steady while the individual parts move.
    const bounds = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - bounds.left) / bounds.width;
    const y = (e.clientY - bounds.top) / bounds.height;
    setGesture(x < .26 && y > .55 ? 'wag' : y < .64 ? 'tilt' : 'hop');
  }}>{body}</button> : <span {...props}>{body}</span>;
}
