/** Controls built in ways the 21 pages do not have, each next to a plain word that says what it is. */
const icon = `<svg width="16" height="16"><path d="M0 0h9v9z"/></svg>`;
export const CASES = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cases</title><style>body{margin:8px;font:14px sans-serif}.shout{text-transform:uppercase}.ib>span{display:inline-block}.star::after{content:" *"}.css::before{content:"Close"}.pua::before{content:"\\f00d"}.pt{cursor:pointer}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}.card{position:relative;width:200px;height:60px}.card a{display:block}.card img{position:absolute;inset:0}</style></head><body>
<h2>Names</h2>
<x-button>Save draft</x-button><x-button><img alt="Slotted picture" width="16" height="16"></x-button><x-field><span slot="label">Slotted label</span></x-field>
<button aria-labelledby="l1" aria-label="From aria-label">x</button><span id="l1">From labelledby</span>
<button><span aria-hidden="true">close</span> Close panel</button><button><span aria-hidden="true">delete</span></button>
<button class="shout">${icon} Send now</button><button class="shout"><svg width="16" height="16"><title>arrow</title><path d="M0 0h9v9z"/></svg> Send later</button>
<button><img alt="Share" width="16" height="16"> Share</button><button><img alt="PayPal" width="16" height="16"> Check out</button>
<button class="ib"><span>Inbox</span><span>12</span></button><a href="/b"><div><span style="display:inline-block">Weekly</span><span style="display:inline-block">Report</span></div></a>
<a href="/e1" title="Edit section: History">edit</a><a href="/e2" title="Opens in a new tab">Annual report</a><a href="/e3" title="Next page">»</a><button title="Remove">x</button><a href="/e4" title="The whole long file name.pdf">The whole long fi…</a>
<button class="css"></button><button class="pua"></button><button class="pua">Search</button><label class="star" for="s1">Street</label><input id="s1">
<label for="m1">Phone</label><label for="m1">with country code</label><input id="m1">
<label for="h1">Amount <span hidden>in whole euros</span><style>.q{}</style></label><input id="h1"><label for="h2" hidden>Hidden label</label><input id="h2" placeholder="Shown hint">
<label><input type="checkbox"> Remind me <input size="2" value="3" aria-label="Days"> days before</label>
<label><input type="radio" name="r"> Every <select aria-label="Unit"><option>day</option><option selected>week</option></select></label>
<label for="al" aria-label="Spoken label">Seen label</label><input id="al">
<div contenteditable style="border:1px solid">Dear all</div><div role="textbox" contenteditable aria-placeholder="Write a reply" style="border:1px solid;height:20px"></div>
<div role="combobox" tabindex="0" aria-expanded="false">Round trip</div><div role="slider" tabindex="0" aria-valuenow="3">o</div><div role="searchbox" tabindex="0">kettles</div>
<ul role="listbox" tabindex="0"><li role="option">Red</li><li role="option">Blue</li></ul><div role="grid" tabindex="0"><div role="row"><div role="gridcell">Cell</div></div></div>
<h2>Roles</h2>
<input type="search" aria-label="Search box"><input type="number" aria-label="How many"><input type="date" aria-label="Day"><input type="time" aria-label="Hour"><input type="datetime-local" aria-label="Start"><input type="month" aria-label="Month"><input type="week" aria-label="Week"><input type="color" aria-label="Colour"><input list="dl" aria-label="With list"><datalist id="dl"><option>one</option></datalist>
<select multiple aria-label="Many"><option>a</option><option selected>b</option></select><select size="3" aria-label="Tall"><option>a</option></select>
<a href="/r1" role="none">None link</a><button role="presentation">Presentation button</button><div role="foo button" tabindex="0">Second role</div><div role="BUTTON" tabindex="-1">Capital role</div><div role="xyz" tabindex="0">Unknown role</div><input type="checkbox" role="switch" checked aria-label="Native switch"><button role="link">Button as link</button>
<a name="top">Named anchor</a><a class="pt">Script anchor</a><a onclick="x()">Handler anchor</a><summary>Loose summary</summary><details><p>No summary given</p></details>
<h2>States</h2>
<div role="toolbar" aria-disabled="true"><button>In a disabled bar</button><div role="button" tabindex="0">Also in it</div></div><fieldset disabled><legend><input aria-label="In the legend"></legend><input aria-label="In the fieldset"><div role="button" tabindex="0">Div in the fieldset</div></fieldset>
<input readonly value="fixed" aria-label="Read only"><textarea readonly aria-label="Read only area"></textarea><div role="textbox" tabindex="0" aria-readonly="true" aria-label="Aria read only"></div>
<button popovertarget="pop">Opens a popover</button><div id="pop" popover>Popover text</div><button aria-pressed="mixed">Partly pressed</button><button aria-checked="true">Checked button</button>
<input required aria-label="Empty and required"><input type="email" value="nope" aria-label="Wrong at load"><input type="checkbox" required aria-label="Must tick"><input type="number" max="3" value="9" aria-label="Too many">
<div role="option" aria-selected="true">Loose option</div><div role="listbox"><div role="option" aria-selected="false">No</div><div role="option" aria-checked="true">Ticked</div></div><button aria-expanded="true" aria-haspopup="menu">Has a menu</button>
<h2>Which are listed</h2>
<div class="card"><a href="/c1"><img alt="Cover picture" width="200" height="60"></a></div><div class="card"><a href="/c2" style="display:inline"><img alt="Cover picture 2" width="200" height="60"></a></div>
<table role="grid"><tr role="row"><td role="gridcell" tabindex="0">1</td><td role="gridcell" tabindex="-1">2</td><td role="gridcell" tabindex="-1" aria-selected="true">3</td></tr></table>
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" usemap="#map" width="60" height="30" alt="Map"><map name="map"><area shape="rect" coords="0,0,30,30" href="/north" alt="North"><area shape="rect" coords="30,0,60,30" href="/south" alt="South"></map>
<div aria-hidden="true"><button>Hidden from readers</button></div><a class="sr" href="#top">Skip link</a><button style="display:contents">No box of its own</button><div style="height:0;overflow:hidden"><button>Clipped away</button></div><div style="opacity:0"><button>Clear</button></div>
<section style="margin-top:2500px;content-visibility:auto"><button>Out of view</button><p>Text out of view</p></section>
<video controls width="200" height="60"></video><x-closed></x-closed><x-inside tabindex="0"></x-inside>
<script>
customElements.define("x-button",class extends HTMLElement{connectedCallback(){this.attachShadow({mode:"open"}).innerHTML='<button><slot></slot></button>';}});
customElements.define("x-field",class extends HTMLElement{connectedCallback(){this.attachShadow({mode:"open"}).innerHTML='<label for="i"><slot name="label"></slot></label><input id="i">';}});
customElements.define("x-closed",class extends HTMLElement{connectedCallback(){this.attachShadow({mode:"closed"}).innerHTML='<button>In a closed root</button>';}});
customElements.define("x-inside",class extends HTMLElement{constructor(){super();const i=this.attachInternals();i.role="button";i.ariaLabel="Named inside";this.style.cssText="display:inline-block;width:20px;height:20px";}});
document.getElementById("pop").showPopover();
</script></body></html>`;
export const MODAL = `<!doctype html><title>Modal</title><body><button>Behind the modal</button><input aria-label="Field behind"><dialog id="d"><h2>Really?</h2><button>Delete</button><button>Keep</button></dialog><script>d.showModal()</script></body>`;
export const HIDDEN_APP = `<!doctype html><title>App</title><body><div id="root" aria-hidden="true"><button>Behind the dialog</button><a href="/x">Link behind</a></div><div style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div><div role="dialog" aria-modal="true" aria-label="Rename" style="position:fixed;inset:100px;background:#fff"><input aria-label="Name"><button>Rename</button></div></body>`;
