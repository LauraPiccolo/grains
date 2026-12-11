import Link from "next/link"
import { useEffect, useState } from "react"

export default function Info({ factorsIndex, letters, currentRange, oldRange, nextRange, nyquist, sensitivity, setSensitivity, allFactors, highTransition, setBackgroundColor, setTextColor, textColor, backgroundColor, live, baseValue, highValues, lettersOrder, lettersHigh, variation, consoleOpen, setConsoleOpen }) {
    
    useEffect(() => {
        const onKey = (e) => {if(e.key === 'c') setConsoleOpen((consoleOpen) => !consoleOpen)}
        document.addEventListener('keypress', onKey)
        return () => document.removeEventListener('keypress', onKey)
    }, [])

    // factorsIndex is indexed by band: find the letter that band drives
    const letterOfBand = (band) => letters[lettersOrder.indexOf(band)]

    return (
        <header className={consoleOpen ? 'header__open':''}>
            <div className="console__open" onClick={() => setConsoleOpen((consoleOpen) => !consoleOpen)}>
                {consoleOpen ? 'Close' : 'Open'} Console
            </div>
            <div style={{ display: consoleOpen ? 'block' : 'none' }} className="console">
                <h2>INFORMATION</h2>
                <h3>Letter shifting</h3>
                <ul>
                    <ul className="single_factor">
                        {factorsIndex.length > 0 &&
                            factorsIndex.map((fac, index) => {
                                if(fac.factor === 0) return (
                                <li key={`factor--0--${index}`}>Connection between [ {letterOfBand(index)} and {letterOfBand(fac.linkedTo)} ] (factor {fac.factor} — value {Math.round(allFactors[fac.factor] * 100) / 100})</li>
                            )})
                        }
                    </ul>
                    <ul className="single_factor">
                        {factorsIndex.length > 0 &&
                            factorsIndex.map((fac, index) => {
                                if(fac.factor === 1) return (
                                <li key={`factor--1--${index}`}>Connection between [ {letterOfBand(index)} and {letterOfBand(fac.linkedTo)} ] (factor {fac.factor} — value {Math.round(allFactors[fac.factor] * 100) / 100})</li>
                            )})
                        }
                    </ul>
                    <ul className="single_factor">
                        {factorsIndex.length > 0 &&
                            factorsIndex.map((fac, index) => {
                                if(fac.factor === 2) return (
                                <li key={`factor--2--${index}`}>Connection between [ {letterOfBand(index)} and {letterOfBand(fac.linkedTo)} ] (factor {fac.factor} — value {Math.round(allFactors[fac.factor] * 100) / 100})</li>
                            )})
                        }
                    </ul>
                </ul>
                <h3>Frequencies</h3>
                <ul>
                    <li>Base  [ {lettersHigh.length > 0 ? `${lettersHigh[0].lo} — ${lettersHigh[0].hi} Hz` : '…'} ] — {Math.round(baseValue)}</li>
                    <li>Variation  — {Math.round(variation)}</li>
                    <br/>
                    {
                        lettersHigh.length > 1 && letters.map((letter, index) => {
                            let i = lettersOrder[index]
                            return (
                                <li key={`high--${index}`}>{letter.toUpperCase()}  = {i + 1}, frequencies [ {lettersHigh[i + 1].lo} — {lettersHigh[i + 1].hi} Hz ]: {Math.round(highValues[i])}</li>
                            )
                        })
                    }
                </ul>
                <h3>Boundaries</h3>
                <p>TOTAL: 0 — {nyquist} Hz</p>
                <p>PREVIOUS: {oldRange ? `${oldRange.fMin} — ${oldRange.fMax} Hz` : '—'}
                <br/>CURRENT: {currentRange ? `${currentRange.fMin} — ${currentRange.fMax} Hz` : '—'}
                <br/>NEXT (heard so far): {nextRange ? `${nextRange.fMin} — ${nextRange.fMax} Hz` : 'not enough music yet'}</p>
                <p style={{color: 'yellow'}}>{highTransition && "Recalculating boundaries"}.</p>
                <br />
                <hr />
                <br />
                <div className="console__sensitivity">
                    <h2>SENSITIVITY</h2>
                    <input type="range" className="sensitivity" value={sensitivity} id="sensitivity" name="sensitivity" min="1" max="10" onChange={(event) => setSensitivity(event.target.value)} />
                    <br />
                    <br />
                    <p>Current sensitivity: {sensitivity}</p>
                </div>
                <br />
                <hr />
                <br />
                <div className="console__colors">
                    <h2>COLORS</h2>
                    <div className="flex">
                        <h3>Background Color</h3>
                        <input className="color-picker" type="color" value={backgroundColor} onChange={(e) => setBackgroundColor(e.target.value)} />
                    </div>
                    <div className="flex">
                        <h3>Text Color</h3>
                        <input className="color-picker" type="color" value={textColor} onChange={(e) => setTextColor(e.target.value)} />
                    </div>
                </div>
                <br />
                <hr />
                <br />
                {/* <div className="console__mode">
                    <h2>CURRENTLY IN {live ? "LIVE" : "PLAYLIST"} MODE</h2>
                    <Link href={live ? '/playlist':'/live'}>
                        <button className="mode_switch">
                            Switch to {!live ? "LIVE" : "PLAYLIST"} Mode
                        </button>
                    </Link>
                </div> */}
            </div>
        </header>
    )
}