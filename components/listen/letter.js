import { forwardRef } from "react";

// The font axes (BASE / HGHT / VRTN) are written straight to the DOM by
// ListenVisual's animation loop through this ref, without going through React.
const Letter = forwardRef(function Letter({ letter, textColor }, ref) {
    return (
        <span ref={ref} className="logo__letter" style={{ color: textColor }}>
            {letter}
        </span>
    )
})

export default Letter;
