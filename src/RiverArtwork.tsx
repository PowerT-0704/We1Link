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
      <path d="M454 65q6 -1 10 4q3 -6 10 -6M480 53q4 0 6 3q3 -4 8 -4M421 51q6 0 10 4q3 -6 11 -6" strokeWidth="1.8"/>
      <path d="M333 148L704 148M441 148V110M614 150V103" strokeWidth="3"/>
      <path d="M366 148L441 111L503 148M535 148L614 104L700 148M399 148L441 111L483 148M554 148L614 104L672 148M419 148L441 111L463 148M582 148L614 104L645 148"/>
    </g>
    <path d="M0 185Q308 200 449 173T725 157Q839 166 960 116V204H0Z" fill="url(#riverFlow)" opacity=".45"/>
    <path d="M-5 164Q225 221 495 178T960 151V204H0Z" fill="url(#riverMist)" opacity=".52"/>
    <path d="M289 184Q457 145 644 178T963 152M260 188Q447 150 641 183T963 162" fill="none" stroke="currentColor" opacity=".52"/>
  </svg>;
}

// Fixed scenery behind the glass. No blur pass over scrolling cards.
export function MistArtwork() {
  return <svg className="mist-art" viewBox="0 0 1000 214" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="mistRidge" x2="0" y2="1">
        <stop stopColor="var(--mist-ridge)" stopOpacity=".56"/>
        <stop offset="1" stopColor="var(--mist-ridge)" stopOpacity=".03"/>
      </linearGradient>
      <linearGradient id="mistBank">
        <stop stopColor="var(--pastel)" stopOpacity="0"/>
        <stop offset=".48" stopColor="var(--mist-ridge)" stopOpacity=".32"/>
        <stop offset="1" stopColor="var(--pigment)" stopOpacity=".57"/>
      </linearGradient>
      <linearGradient id="sunPath" x2="0" y2="1">
        <stop stopColor="#fff7ce"/><stop offset="1" stopColor="#fff1ce" stopOpacity="0"/>
      </linearGradient>
    </defs>
    <path fill="url(#mistRidge)" d="M158 157Q238 144 305 114T400 109Q440 120 493 98T593 88Q632 101 665 85T724 72Q762 83 803 60T908 62Q955 69 1000 26V158Z"/>
    <path fill="url(#mistRidge)" d="M170 160Q285 132 370 138Q449 122 476 112T538 114Q593 137 625 119Q715 77 765 98Q834 119 899 80T1000 75V159Z"/>
    <path fill="url(#mistBank)" d="M193 169Q285 139 398 160T620 145Q699 124 729 129Q848 130 916 108T1000 92V214H193Z"/>
    <path fill="var(--mist-haze)" opacity=".68" d="M0 160Q380 170 538 151Q646 140 741 147Q627 150 589 164Q568 170 692 180T988 214H0Z"/>
    <path fill="url(#sunPath)" d="M493 155L550 151L530 154L563 155L511 159L545 161L489 163L542 164L497 171L526 173L465 181L533 181L435 202L458 174L505 168L487 167L523 161L484 160L515 156Z"/>
    <g stroke="var(--mist-edge)" fill="none" strokeLinecap="round">
      <path d="M201 172 Q310 195 495 177 T764 191 T1030 156M230 184 Q330 198 513 187 T793 200 T1013 173" opacity=".7"/>
      <path d="M0 178 Q219 233 488 200 T855 195 Q949 188 1000 155" strokeWidth="2" opacity=".56"/>
      <path d="M416 162h40m-6 3h20m92 8h56m-35 3h15m-183 8h29m122 11h79"/>
    </g>
    <g stroke="currentColor" fill="none" strokeLinecap="round" opacity=".73">
      <path d="M393 65q6 -1 10 4q2 -5 9 -6M418 48q4 -1 7 3q3 -4 7 -4M438 58q3 0 5 2q2 -3 6 -3" strokeWidth="1.5"/>
      <path d="M573 143h31l-5 3h-21zM588 142v-14l-8 12h8m3-10v10h7z" fill="currentColor" strokeWidth=".8"/>
    </g>
  </svg>;
}
