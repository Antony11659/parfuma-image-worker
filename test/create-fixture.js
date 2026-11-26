import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import sharp from 'sharp'

const output = process.argv[2]
if (!output?.endsWith('.png')) throw new Error('Supply a .png path for the synthetic source.')

const capRidges = Array.from({ length: 36 }, (_, i) => {
  const x = 340 + i * 6.8
  return `<path d="M${x} 181v156" stroke="url(#ridge)" stroke-width="${i % 3 ? 2 : 3.6}"/>`
}).join('')
const glassFlutes = Array.from({ length: 23 }, (_, i) => {
  const x = 266 + i * 17.4
  return `<path d="M${x} 492Q${x + 13} 581 ${x} 991" stroke="url(#glassDetail)" stroke-width="${4 + i % 4}"/>`
}).join('')
const engravings = Array.from({ length: 15 }, (_, i) => {
  const r = 25 + i * 5.1
  return `<ellipse cx="455" cy="689" rx="${r}" ry="${r * 0.6}" transform="rotate(${i * 11} 455 689)" stroke="#D5A764" stroke-width="1.1" opacity=".72"/>`
}).join('')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200" viewBox="0 0 900 1200">
  <defs>
    <linearGradient id="metal"><stop stop-color="#2c2636"/><stop offset=".13" stop-color="#a09aa2"/>
      <stop offset=".28" stop-color="#f8e7cf"/><stop offset=".38" stop-color="#706372"/>
      <stop offset=".54" stop-color="#262233"/><stop offset=".76" stop-color="#b5a3a1"/>
      <stop offset=".91" stop-color="#f4d5ac"/><stop offset="1" stop-color="#4f4249"/></linearGradient>
    <linearGradient id="ridge" x2="0" y2="1"><stop stop-color="#fff1cc"/><stop offset=".48" stop-color="#4f465b"/>
      <stop offset=".75" stop-color="#191722"/><stop offset="1" stop-color="#dcd0be"/></linearGradient>
    <linearGradient id="glass"><stop stop-color="#382215"/><stop offset=".06" stop-color="#c98950"/>
      <stop offset=".12" stop-color="#febd73"/><stop offset=".19" stop-color="#6b3240"/>
      <stop offset=".44" stop-color="#44212a"/><stop offset=".67" stop-color="#321b2a"/>
      <stop offset=".87" stop-color="#874241"/><stop offset=".96" stop-color="#e99b55"/>
      <stop offset="1" stop-color="#39252e"/></linearGradient>
    <linearGradient id="liquid" x2="0" y2="1"><stop stop-color="#18111b" stop-opacity=".38"/>
      <stop offset=".31" stop-color="#8b3823" stop-opacity=".1"/><stop offset=".8" stop-color="#c8793b" stop-opacity=".48"/>
      <stop offset="1" stop-color="#e3b068" stop-opacity=".8"/></linearGradient>
    <linearGradient id="glassDetail" x2="0" y2="1"><stop stop-color="#ffe0b1" stop-opacity=".32"/>
      <stop offset=".28" stop-color="#c17f69" stop-opacity=".03"/><stop offset=".77" stop-color="#281724" stop-opacity=".2"/>
      <stop offset="1" stop-color="#ffe4b0" stop-opacity=".5"/></linearGradient>
    <linearGradient id="label" x2="0" y2="1"><stop stop-color="#302230"/><stop offset=".48" stop-color="#1d1621"/>
      <stop offset="1" stop-color="#372330"/></linearGradient>
    <path id="shape" d="M322 350H578Q588 377 606 388L643 410Q664 421 670 455
      L685 942Q687 1015 638 1031Q573 1053 451 1053Q325 1053 258 1032Q214 1016 214 956L227 458
      Q230 428 256 412L294 390Q316 375 322 350Z"/>
    <clipPath id="bodyClip"><use href="#shape"/></clipPath>
    <clipPath id="capClip"><rect x="331" y="181" width="250" height="152" rx="21"/></clipPath>
  </defs>
  <rect x="353" y="295" width="200" height="94" rx="16" fill="url(#metal)" stroke="#8f624e" stroke-width="3"/>
  <use href="#shape" fill="url(#glass)" stroke="#e6a66f" stroke-width="4"/>
  <g clip-path="url(#bodyClip)">
    <path d="M244 512Q455 486 659 514L674 1027H225Z" fill="url(#liquid)"/>
    <path d="M230 501Q435 471 673 501" stroke="#efb990" stroke-opacity=".42" stroke-width="2" fill="none"/>
    ${glassFlutes}
    <path d="M239 474Q241 431 291 410L341 390M648 464Q648 433 610 417L573 393"
      stroke="#fbe1ba" stroke-opacity=".58" stroke-width="5" fill="none"/>
    <path d="M236 977Q255 1016 451 1018Q631 1018 668 977" stroke="#edb87e" stroke-width="7" stroke-opacity=".78" fill="none"/>
    <path d="M229 989Q255 1037 451 1039Q641 1037 670 987" stroke="#452035" stroke-width="11" fill="none"/>
    <path d="M250 1015Q360 1048 451 1044Q558 1045 650 1014" stroke="#ffe1ad" stroke-opacity=".65" stroke-width="3" fill="none"/>
  </g>
  <rect x="294" y="548" width="322" height="322" rx="22" fill="url(#label)" stroke="#c68f58" stroke-width="3"/>
  <rect x="306" y="560" width="298" height="297" rx="15" fill="none" stroke="#987453" stroke-width="1.7"/>
  <path d="M318 587h41m192 0h41M318 831h41m192 0h41" stroke="#a16f42" stroke-width="2"/>
  <g fill="none">${engravings}</g>
  <path d="M406 789v-26h15m-15 12h12m11-12h13v26h-13zM450 789v-26h12v13h-12m8 0 7 13
    m8 0v-26l9 13 9-13v26m13 0h10m-5 0v-26l-5 5" fill="none" stroke="#f4d2a1" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M399 812h111" stroke="#a16f42" stroke-width="1.6"/>
  <rect x="331" y="181" width="250" height="152" rx="21" fill="url(#metal)" stroke="#d8c4aa" stroke-width="3"/>
  <g clip-path="url(#capClip)" opacity=".7">${capRidges}</g>
  <path d="M339 197Q452 171 572 198M340 316Q452 337 572 315" stroke="#f6dbb1" stroke-width="3" fill="none" opacity=".65"/>
  <path d="M353 336Q452 347 551 336M355 351Q452 362 551 350" stroke="#dcc09e" stroke-width="3" fill="none"/>
</svg>`

await mkdir(dirname(output), { recursive: true })
await writeFile(output, await sharp(Buffer.from(svg)).png().toBuffer(), { flag: 'wx' })
console.log(output)
