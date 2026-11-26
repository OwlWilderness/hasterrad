const methods = Object.freeze({urbit:['Urbit','urbit.svg'],remilianet:['RemiliaNET','remilia.png'],ethereum:['Ethereum','ethereum.svg']});
const ids = Object.keys(methods);
const unavailable = Object.freeze({urbit:'unavailable',remilianet:'unavailable',ethereum:'unavailable'});
const snapshot = (state, error = null) => Object.freeze({version:1,state,providers:unavailable,chooser:false,account:null,error});
const states = ['signed-out','pending','signing','error','authenticated'];
const availability = ['available','pending-approval','unavailable'];
const errors = Object.freeze({
  'session-unavailable':'Account service unavailable.',
  'sign-in-failed':'Sign-in was not completed.',
  'sign-out-unconfirmed':'Sign-out was not confirmed.',
});
const owns = (obj,key) => Object.hasOwn(obj,key);
const exact = (obj, keys) => obj !== null && typeof obj === 'object' &&
  [null,Object.prototype].includes(Object.getPrototypeOf(obj)) &&
  Reflect.ownKeys(obj).length === keys.length && keys.every(k => owns(obj,k));
const validLabel = label => typeof label === 'string' && label.length <= 192 &&
  [...label].length <= 96 && /[^\s\p{Cf}]/u.test(label) && !/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(label);

function copyView(value) {
  const invalid = () => snapshot('error','session-unavailable');
  if (!exact(value,['version','state','providers','chooser','account','error'])) return invalid();
  const {version,state,providers,chooser,account,error} = value;
  if (version !== 1 || !states.includes(state) || typeof chooser !== 'boolean' || !exact(providers,ids)) return invalid();
  const caps = Object.fromEntries(ids.map(id=>[id,providers[id]]));
  if (!Object.values(caps).every(s=>availability.includes(s))) return invalid();
  if (state === 'error' ? typeof error !== 'string' || !owns(errors,error) : error !== null) return invalid();
  let shown = null;
  if (state === 'authenticated') {
    if (!exact(account,['provider','displayName'])) return invalid();
    const {provider,displayName} = account;
    if ((provider !== null && !ids.includes(provider)) || !validLabel(displayName)) return invalid();
    shown = Object.freeze({provider,displayName});
  } else if (account !== null) return invalid();
  return Object.freeze({version,state,providers:Object.freeze(caps),chooser,account:shown,error});
}

const asset = path => new URL(path, import.meta.url).href;
const node = (tag, text) => Object.assign(document.createElement(tag),text === undefined ? {} : {textContent:text});
const button = (label, listener) => {
  const el = node('button',label); el.type = 'button'; el.addEventListener('click',listener); return el;
};
const icon = (path, size = 24) => Object.assign(node('img'),{src:asset(`./assets/${path}`),alt:'',width:size,height:size});
const providerState = {'available':'Available','pending-approval':'Pending approval','unavailable':'Unavailable'};

export class RadsigdorLogin extends HTMLElement {
  #view = snapshot('pending');
  #root;
  #panel;
  #methods;
  #providerRows;
  #status;
  #identity;
  #name;
  #method;
  #chooser;
  #logout;
  #refresh;

  constructor() {
    super();
    this.#root = this.attachShadow({mode:'open'});
    const link = Object.assign(node('link'),{rel:'stylesheet',href:asset('./widget.css')});
    this.#panel = node('section'); this.#panel.className = 'panel';
    this.#panel.setAttribute('aria-label','Account controls');
    const caption = node('div','ACCOUNT');caption.className='caption';
    this.#methods = node('div'); this.#methods.className = 'methods';
    this.#methods.setAttribute('role','group'); this.#methods.setAttribute('aria-label','Provider availability');
    this.#providerRows = ids.map(id=>{
      const [label,file] = methods[id];
      const tile = node('div'); tile.className = 'tile';
      const control = button(undefined,()=>this.#emit('login',{provider:id}));
      control.setAttribute('aria-label',`Sign in with ${label}`);
      const desc = node('span'); desc.id = `availability-${id}`;
      control.setAttribute('aria-describedby',desc.id);
      control.append(icon(file,id==='remilianet'?26:24));
      tile.append(control,node('span',label),desc);this.#methods.append(tile);
      return {id,control,desc};
    });
    const status = this.#status = node('p'); status.className = 'status';
    status.setAttribute('role','status'); status.tabIndex = -1;
    this.#identity = node('div'); this.#identity.className = 'identity';
    this.#method = node('span'); this.#method.className = 'method';
    this.#name = node('bdi'); this.#name.className = 'name';
    this.#identity.append(this.#name,this.#method);
    const actions = node('div'); actions.className = 'actions';
    this.#chooser = button('Choose sign-in method',()=>this.#emit('login',{provider:null}));
    this.#logout = button(undefined,()=>this.#emit('logout',{}));
    this.#refresh = button(undefined,()=>this.#emit('refresh',{}));
    actions.append(this.#chooser,this.#logout,this.#refresh);
    this.#panel.append(caption,this.#methods,status,this.#identity,actions);
    this.#root.append(link,this.#panel); this.#render();
  }

  connectedCallback() {
    if (owns(this,'view')) { const value=this.view; delete this.view; this.view=value; }
  }
  get view() { return this.#view; }
  set view(value) {
    try { this.#view = copyView(value); } catch { this.#view = snapshot('error','session-unavailable'); }
    this.#render();
  }
  #emit(action,detail) {
    this.dispatchEvent(new CustomEvent(`radsigdor-${action}`,{bubbles:true,composed:true,detail:Object.freeze(detail)}));
  }
  #render() {
    const {state,providers,chooser,account,error} = this.#view;
    const active = this.#root.activeElement;
    const offerLogin = state === 'signed-out' || error === 'sign-in-failed';
    const hideMethods = !!account || error === 'sign-out-unconfirmed';
    this.#methods.hidden = hideMethods;
    this.#chooser.hidden = !(offerLogin && chooser);
    this.#logout.hidden = !(account || error === 'sign-out-unconfirmed');
    this.#refresh.hidden = !(error && error !== 'sign-out-unconfirmed');
    if (!this.#logout.hidden) {
      this.#logout.replaceChildren(icon('sign-out.svg',20),node('span',account ? 'Sign out' : 'Retry sign out'));
    }
    this.#refresh.textContent = 'Retry session check';
    for (const {id,control,desc} of this.#providerRows) {
      control.disabled = !offerLogin || providers[id] !== 'available';
      desc.textContent = providerState[providers[id]];
      desc.dataset.availability = providers[id];
    }
    this.#identity.hidden = !account;
    this.#name.textContent = account?.displayName ?? '';
    this.#method.textContent = account ? (account.provider ? `Verified sign-in method: ${methods[account.provider][0]}` : 'Sign-in method not reported by this app') : '';
    const statusText = error ? errors[error] : ({'signed-out':'Signed out','pending':'Checking account…','signing':'Signing in…','authenticated':'Signed in'})[state];
    if (this.#status.textContent !== statusText) this.#status.textContent = statusText;
    if (active && (active.disabled || active.hidden || (hideMethods && this.#methods.contains(active)))) this.#status.focus();
  }
}

customElements.define('radsigdor-login',RadsigdorLogin);
