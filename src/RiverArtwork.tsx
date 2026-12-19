// A layered river valley, drawn in banner coordinates so it stays behind the live labels.
export function RiverArtwork() {
  return <svg className="river-art" viewBox="0 0 960 204" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="riverMist"><stop stopColor="white" stopOpacity="0"/><stop offset=".57" stopColor="white" stopOpacity=".68"/><stop offset="1" stopColor="white" stopOpacity=".25"/></linearGradient>
      <linearGradient id="riverFlow" x1=".13" y1="0" x2=".95" y2=".5"><stop stopColor="var(--flow-from,#60d8d2)"/><stop offset="1" stopColor="var(--flow-to,#4069cb)"/></linearGradient>
    </defs>
    <g fill="url(#riverMist)">
      <path d="M0 151 Q120 124 205 123 T354 108 Q408 70 437 87 L486 107 Q528 127 571 91 T650 84 L734 115 Q824 144 900 94 L960 81V204H0Z" opacity=".36"/>
      <path d="M0 150 Q180 149 250 124 T414 137 C500 171 561 98 643 110 S734 161 834 133 L960 93V204H0Z" opacity=".44"/>
    </g>
    <g stroke="currentColor" fill="none" strokeLinecap="round" opacity=".68">
      <path className="birds" d="M454 65q6 -1 10 4q3 -6 10 -6M480 53q4 0 6 3q3 -4 8 -4M421 51q6 0 10 4q3 -6 11 -6" strokeWidth="1.8"/>
      <path d="M333 148L704 148M441 148V110M614 150V103" strokeWidth="3"/>
      <path d="M366 148L441 111L503 148M535 148L614 104L700 148M399 148L441 111L483 148M554 148L614 104L672 148M419 148L441 111L463 148M582 148L614 104L645 148"/>
    </g>
    <path d="M0 185Q308 200 449 173T725 157Q839 166 960 116V204H0Z" fill="url(#riverFlow)" opacity=".45"/>
    <path d="M-5 164Q225 221 495 178T960 151V204H0Z" fill="url(#riverMist)" opacity=".52"/>
    <path d="M289 184Q457 145 644 178T963 152M260 188Q447 150 641 183T963 162" fill="none" stroke="currentColor" opacity=".52"/>
  </svg>;
}
