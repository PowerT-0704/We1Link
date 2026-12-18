// Shared, static backdrop for the window and onboarding. Only the two
// edge highlights need diffusion; scrolling never repaints a full-screen SVG.
export function GlassScene() {
  return <div className="glass-scene" aria-hidden="true">
    <span className="glass-orb" />
    <span className="glass-orb" />
  </div>;
}
