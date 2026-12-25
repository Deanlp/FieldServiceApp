// Sample screens only: every person, address, number and job here is made up. Nothing is saved or sent.
{
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DAYS = [['2027-01-11','Mon 11'],['2027-01-12','Tue 12'],['2027-01-13','Wed 13'],['2027-01-14','Thu 14'],['2027-01-15','Fri 15']];
const LONG = {'2027-01-11':'Monday 11 January','2027-01-12':'Tuesday 12 January','2027-01-13':'Wednesday 13 January','2027-01-14':'Thursday 14 January','2027-01-15':'Friday 15 January'};
const TODAY = '2027-01-12', ME = 'Technician A', TECHS = ['Technician A','Technician B'];
const PARTNERS = ['None, came direct','SMEG','Azoza','Hirschs','Partner A'];
const TYPES = ['Fridge','Freezer','Washing machine','Dishwasher','Gas oven','Electric oven','Hob','Tumble dryer','Extractor fan','Microwave','Other'];
const STATUS = {
  book:['To book','hot'], progress:['In progress','main'], check:['To check','hot'], approval:['Waiting for approval','warn'],
  parts:['Waiting for parts','warn'], smeg:['To submit to SMEG','warn'], closed:['Closed','ok']};
const PARTS = ['Needed','Quoted','Approved','Ordered','Arrived'];

const start = () => ({
  role:'office', filter:'open', q:'', day:TODAY, partFilter:'all', who:'people',
  draft:{}, nj:null, paste:'', seq:9013,
  companies:[
    {id:1,name:'Milkwood Property Managers',phone:'021 555 0140',email:'repairs@milkwood.example',address:'2 Lantern Road, Milkwood',notes:'Approves quotes by email.'},
    {id:2,name:'Seaview Holiday Lets',phone:'021 555 0177',email:'office@seaview.example',address:'40 Tide Street, Seaview',notes:'Wants all jobs on one statement.'}],
  contacts:[
    {id:1,name:'Nandi Example',phone:'082 555 0101',email:'nandi@home.example',address:'14 Kettle Lane, Milkwood',company:null},
    {id:2,name:'Peter Sample',phone:'083 555 0122',email:'peter@milkwood.example',address:'2 Lantern Road, Milkwood',company:1},
    {id:3,name:'Aisha Testcase',phone:'084 555 0133',email:'aisha@home.example',address:'7 Harbour Steps, Seaview',company:null},
    {id:4,name:'Johan Voorbeeld',phone:'072 555 0144',email:'johan@home.example',address:'31 Protea Close, Fynbos Park',company:null},
    {id:5,name:'Lindiwe Demo',phone:'073 555 0155',email:'lindiwe@seaview.example',address:'40 Tide Street, Seaview',company:2},
    {id:6,name:'Grace Placeholder',phone:'076 555 0166',email:'grace@home.example',address:'9 Orchard Walk, Fynbos Park',company:null},
    {id:7,name:'Marco Mockup',phone:'079 555 0188',email:'marco@home.example',address:'22 Quarry Road, Milkwood',company:null}],
  jobs:[
    J(9012,'book',3,3,'Washing machine','LG','WM-DEMO8','','None, came direct','','client','Won\'t drain, water stays in the drum.','7 Harbour Steps, Seaview',{books:'Assessment quote sent'}),
    J(9011,'book',1,2,'Gas oven','SMEG','OV-DEMO60','','SMEG','000111','client','Oven will not light. Gas smell checked, none.','14 Kettle Lane, Milkwood',{fee:true,books:'Assessment fee paid'}),
    J(9010,'progress',4,4,'Dishwasher','SMEG','DW-DEMO45','SN-DEMO-0451','SMEG','000104','partner','Leaves dishes wet, error light on.','31 Protea Close, Fynbos Park',{warranty:true}),
    J(9009,'progress',6,6,'Fridge','Defy','FR-DEMO12','','Azoza','AZ-20077','partner','Freezer warm since the weekend.','9 Orchard Walk, Fynbos Park',{gate:'DEMO 12'}),
    J(9008,'progress',5,5,'Tumble dryer','Bosch','TD-DEMO07','SN-DEMO-0777','None, came direct','','client','No heat.','Flat 3, 40 Tide Street, Seaview',{fee:true,books:'Assessment fee paid'}),
    J(9007,'parts',7,7,'Washing machine','SMEG','WM-DEMO90','SN-DEMO-0903','SMEG','000098','client','Loud noise on spin.','22 Quarry Road, Milkwood',{fee:true,books:'Assessment fee paid'}),
    J(9006,'check',1,2,'Extractor fan','SMEG','EX-DEMO30','SN-DEMO-0302','SMEG','000090','partner','Fan stops after a minute.','14 Kettle Lane, Milkwood',{warranty:true}),
    J(9005,'progress',3,3,'Microwave','Bosch','MW-DEMO20','SN-DEMO-0200','Partner A','PA-4410','partner','Turntable dead, no light.','7 Harbour Steps, Seaview',{shop:true}),
    J(9004,'check',4,4,'Gas oven','SMEG','OV-DEMO60','SN-DEMO-0604','SMEG','000081','partner','Door will not close.','31 Protea Close, Fynbos Park',{warranty:true}),
    J(9003,'smeg',6,6,'Dishwasher','SMEG','DW-DEMO45','SN-DEMO-0459','SMEG','000072','partner','Pump noisy.','9 Orchard Walk, Fynbos Park',{warranty:true,closedAs:'Repaired'}),
    J(9002,'smeg',7,7,'Fridge','SMEG','FR-DEMO33','','SMEG','000066','partner','Door seal torn.','22 Quarry Road, Milkwood',{warranty:true,closedAs:'Repaired'}),
    J(9001,'closed',1,1,'Washing machine','SMEG','WM-DEMO90','SN-DEMO-0911','SMEG','000051','partner','Will not start.','14 Kettle Lane, Milkwood',{warranty:true,closedAs:'Repaired',closedOn:'2027-01-08'}),
    J(9000,'closed',7,7,'Electric oven','SMEG','OV-DEMO75','SN-DEMO-0750','SMEG','000049','client','Oven trips the power.','22 Quarry Road, Milkwood',{fee:true,books:'Assessment fee paid',closedAs:'Repaired',closedOn:'2027-01-07'}),
    J(8999,'approval',5,5,'Hob','Bosch','HB-DEMO04','SN-DEMO-0404','None, came direct','','client','One plate stays cold.','Flat 3, 40 Tide Street, Seaview',{fee:true,books:'Repair quote sent'})],
  visits:[
    V(1,9010,TODAY,'Technician A',1), V(2,9009,TODAY,'Technician A',2), V(3,9008,TODAY,'Technician B',1),
    V(4,9007,'2027-01-07','Technician A',1,'Not finished','Drum bearing worn. Needs a bearing kit and seal.'),
    V(5,9006,'2027-01-08','Technician B',1,'Not finished','Fan motor overheats. Needs a motor.'),
    V(6,9005,'2027-01-08','Technician A',2,'Not finished','Took it to the workshop to test the board.'),
    V(7,9004,'2027-01-11','Technician B',1,'Finished','Fitted both door hinges. Door closes and seals. Tested at 200 degrees.'),
    V(8,9003,'2027-01-06','Technician A',1,'Finished','Fitted a new drain pump. Ran a full cycle, no noise.'),
    V(9,9002,'2026-12-18','Technician B',1,'Finished','Fitted a new door seal. Holding temperature.'),
    V(10,9001,'2027-01-05','Technician B',1,'Finished','Replaced the door lock. Ran a full wash.'),
    V(11,9000,'2027-01-06','Technician B',1,'Finished','Replaced the bottom element. Tested for an hour, no trips.'),
    V(12,8999,'2027-01-07','Technician A',2,'Not finished','The front plate is burnt out. Needs a new one.')],
  parts:[
    P(1,9007,'Bearing kit','DEMO-1101',3), P(2,9007,'Drum seal','DEMO-1102',4), P(3,9006,'Fan motor','DEMO-2204',0),
    P(4,9004,'Door hinge, pair','DEMO-3310',5), P(5,8999,'Hob plate','DEMO-4402',1)],
  photos:[
    F(9010,'plate'), F(9008,'plate'), F(9007,'plate'), F(9007,'fault'), F(9007,'other'), F(9006,'plate'), F(9006,'fault'), F(9005,'plate'),
    F(9004,'plate'), F(9004,'fault'), F(9004,'other'), F(9003,'plate'), F(9001,'plate'), F(9000,'plate')],
  messages:[
    {job:9010,kind:'booked',to:'Johan Voorbeeld',by:'Office',at:'11 Jan, 10:20',text:'Hi Johan, your visit is booked for Tuesday 12 January.'},
    {job:9007,kind:'parts',to:'Marco Mockup',by:'Office',at:'8 Jan, 09:05',text:'Hi Marco, your parts are ordered.'}],
  todos:[
    {id:1,who:'Technician A',text:'Fetch the drum seal from the courier depot',job:9007,done:false},
    {id:2,who:'Technician A',text:'Return the test meter to the office',job:null,done:false},
    {id:3,who:'Technician B',text:'Buy silicone and cable ties',job:null,done:false}]
});
function J(no,status,site,bill,type,make,model,serial,partner,ref,payer,fault,address,x){
  return {no,status,site,bill,type,make,model,serial,partner,ref,payer,fault,address,warranty:false,fee:false,shop:false,books:'',closedAs:'',closedOn:'',gate:'',...x};}
function V(id,job,date,tech,order,result='',report=''){return {id,job,date,tech,order,result,report};}
function P(id,job,name,code,stage){return {id,job,name,code,stage};}   // stage 5 = fitted
function F(job,kind){return {job,kind};}

let S = start();
const job = no => S.jobs.find(j => j.no === +no);
const person = id => S.contacts.find(c => c.id === +id) || {name:'Not set',phone:'',email:'',address:''};
const company = id => S.companies.find(c => c.id === +id);
const visits = no => S.visits.filter(v => v.job === +no).sort((a,b) => b.date.localeCompare(a.date));
const planned = no => S.visits.find(v => v.job === +no && !v.result);
const partsOf = no => S.parts.filter(p => p.job === +no);
const photo = (no,kind) => S.photos.find(p => p.job === +no && p.kind === kind);
const firstName = n => /^(mr|mrs|ms|dr|prof)\b/i.test(n) ? n : n.split(' ')[0];
const suburb = a => a.split(',').pop().trim();
const dayName = d => LONG[d] || new Date(d+'T12:00').toLocaleDateString('en-ZA',{day:'numeric',month:'long',year:'numeric'});
const pill = (t,c='') => `<span class="pill ${c}">${esc(t)}</span>`;
// Two labels sit beside the status: the fee that still has to be paid, and the appliance that is with us
const noFee = j => j.status === 'book' && j.payer === 'client' && !j.fee;
const spill = j => `<span class="st">${pill(...STATUS[j.status])}${noFee(j) ? ' ' + pill('Waiting for fee','warn') : ''}${j.shop && j.status !== 'closed' ? ' ' + pill('In the workshop','warn') : ''}</span>`;
const isPartner = j => j.partner !== PARTNERS[0];
// A finished SMEG warranty job waits in its own status until it is in the monthly claim
const isSmeg = j => j.partner === 'SMEG';
const toSmeg = j => isSmeg(j) && j.warranty;
const feeText = j => j.payer === 'client' ? 'Client pays before the visit' : j.warranty ? 'None, SMEG warranty' : 'None, partner job';
const billName = j => { const b = person(j.bill), c = company(b.company); return b.name + (c ? ', ' + c.name : ''); };
const mine = j => S.visits.some(v => v.job === j.no && v.tech === ME) || S.todos.some(t => t.job === j.no && t.who === ME);
const mayOpen = j => S.role === 'office' || mine(j);

function pic(kind, j){
  if (kind === 'plate') return `<svg viewBox="0 0 160 120" role="img" aria-label="Rating plate photo"><rect width="160" height="120" fill="#8d9799"/><rect x="16" y="20" width="128" height="80" rx="4" fill="#f5f6f4"/><g fill="#1b2122" font-family="monospace" font-size="9"><text x="24" y="37" font-weight="bold" font-size="12">${esc((j.make||'MAKE').toUpperCase())}</text><text x="24" y="54">MOD ${esc(j.model||'DEMO')}</text><text x="24" y="68">${esc(j.serial||'SN-DEMO-0000')}</text><text x="24" y="82">230V 50Hz 2100W</text></g><path d="M24 90h52M82 90h10M96 90h40" stroke="#1b2122" stroke-width="5" stroke-dasharray="2 1.5 1 1.5"/></svg>`;
  if (kind === 'release') return `<svg viewBox="0 0 160 120" role="img" aria-label="Release form photo"><rect width="160" height="120" fill="#a78b6d"/><g transform="rotate(-3 80 60)"><rect x="38" y="8" width="84" height="106" fill="#fff"/><text x="46" y="24" font-size="9" font-weight="bold" fill="#1b2122" font-family="sans-serif">Release form</text><path d="M46 36h68M46 46h68M46 56h50M46 66h62" stroke="#b9c1c2" stroke-width="3"/><path d="M48 94c8-14 12 6 18-4s8 6 14-2 8 2 16-4" fill="none" stroke="#1d3fa8" stroke-width="2"/><path d="M46 99h60" stroke="#1b2122"/></g></svg>`;
  if (kind === 'fault') return `<svg viewBox="0 0 160 120" role="img" aria-label="Photo of the fault"><rect width="160" height="120" fill="#5d6a6c"/><circle cx="80" cy="60" r="40" fill="#c9d0d1"/><circle cx="80" cy="60" r="27" fill="#3a4547"/><path d="M58 38l16 18-6 8 20 20" fill="none" stroke="#ff7a50" stroke-width="4"/></svg>`;
  return `<svg viewBox="0 0 160 120" role="img" aria-label="Photo of the appliance"><rect width="160" height="120" fill="#cfd8d6"/><rect y="98" width="160" height="22" fill="#a9998a"/><rect x="48" y="16" width="64" height="86" rx="4" fill="#fbfcfb"/><rect x="48" y="16" width="64" height="14" fill="#dfe5e4"/><circle cx="80" cy="64" r="22" fill="#94a5a8"/><circle cx="80" cy="64" r="15" fill="#48575a"/><circle cx="102" cy="23" r="3" fill="#0b5d63"/></svg>`;
}
const PHOTO = {plate:'Rating plate',release:'Azoza release form',fault:'Fault',other:'Appliance'};
const slot = (j,kind,act) => photo(j.no,kind)
  ? `<button class="slot" data-act="view" data-v="${kind}" data-no="${j.no}">${pic(kind,j)}<span>${PHOTO[kind]}</span></button>`
  : `<button class="slot empty" data-act="snap" data-v="${kind}" data-no="${j.no}"><svg viewBox="0 0 160 120" aria-hidden="true"><path d="M58 46h10l5-8h14l5 8h10v34H58z" fill="none" stroke="currentColor" stroke-width="3" opacity=".55"/><circle cx="80" cy="62" r="9" fill="none" stroke="currentColor" stroke-width="3" opacity=".55"/></svg><span>Add ${PHOTO[kind].replace('Rating','rating').replace('Fault','fault').replace('Appliance','appliance')}</span></button>`;

// The seven client messages
const MSG = {
  received:['Job received', j => j.payer === 'client'
    ? `we have your ${low(j.type)} repair on our system. Your job number is AR${j.no}.\n\nThe assessment fee is [fee]. The quote with our payment details is in your email. Once it's paid, we'll book your visit.`
    : `we have your ${low(j.type)} repair from ${j.partner} on our system. Your job number is AR${j.no}.\n\nThere's nothing for you to pay for the visit. We'll message you with the day.`],
  booked:['Visit booked', j => { const v = planned(j.no); return `your visit for the ${low(j.type)} is booked for ${v ? dayName(v.date) : '[day]'}. ${v ? v.tech : 'Our technician'} will be coming.\n\nWe don't work with exact times, but we'll message you when we're on the way. Will someone be home?`; }],
  way:['On the way', j => { const v = planned(j.no); return `it's ${v ? v.tech : ME} from Happy Appliances. I'm on my way to you now for the ${low(j.type)}.`; }],
  quote:['Quote ready', j => `we've checked your ${low(j.type)} and your quote is in your email. Job number AR${j.no}.\n\nReply YES if you'd like us to go ahead. We order the parts once the quote is paid.`],
  parts:['Parts ordered or delayed', j => `the parts for your ${low(j.type)} are ordered. We expect them around [date].\n\nWe'll message you as soon as they arrive.`],
  arrived:['Parts arrived', j => `good news, the parts for your ${low(j.type)} are here. We'd like to come back and finish the job.\n\nWhich days suit you this week?`],
  done:['Job finished', j => { const v = visits(j.no).find(x => x.result); return `your ${low(j.type)} is done. Here's what we did:\n\n${v ? v.report : '[short report]'}\n\nOur workmanship is covered for [cover period]. If anything seems wrong, reply here with AR${j.no}.`; }]};
const low = t => String(t || 'appliance').toLowerCase();
const greet = (j,kind,to) => `Hi ${firstName(person(to).name)}, ${MSG[kind][1](j)}\n\nHappy Appliances`;
const defaultTo = (j,kind) => ['quote'].includes(kind) || (kind === 'received' && j.payer === 'client') ? j.bill : j.site;

const ICON = {
  jobs:'<path d="M5 6h14M5 12h14M5 18h9"/>', planner:'<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  parts:'<circle cx="12" cy="12" r="3"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/>',
  people:'<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-4 3-6 6-6s6 2 6 6M16 5a3.5 3.5 0 010 6M18 14c2 .8 3 3 3 6"/>',
  day:'<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>'};
const TABS = {office:[['jobs','Jobs'],['planner','Planner'],['parts','Parts'],['people','People']], tech:[['day','My day'],['jobs','My jobs']]};

const head = (title,sub='',right='') => `<div class="top"><div><h1>${title}</h1>${sub ? `<p class="soft">${sub}</p>` : ''}</div>${right}</div>`;
const back = (to,label) => `<a class="back" href="#${to}">‹ ${label}</a>`;
const opt = (list,v) => list.map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('');
const field = (id,label,v='',x='') => `<label>${label}<input id="${id}" value="${esc(v)}" ${x}></label>`;

const toOrder = no => partsOf(no).filter(p => p.stage === 0);
const nextLine = j => ({book: noFee(j) ? 'Waiting for the assessment fee' : visits(j.no).length ? 'Book the return visit' : 'Book the first visit',
  progress:(v => v ? `${dayName(v.date)} with ${v.tech}` : 'Repair in the workshop')(planned(j.no)), check: toOrder(j.no).length ? 'Check the report, then quote' : 'Check the report, then close',
  approval:`The quote is with ${j.payer === 'client' ? 'the client' : j.partner}`, parts: partsLine(j.no), smeg:'Put it in the monthly SMEG claim', closed: j.closedAs + (j.closedOn ? ', closed ' + dayName(j.closedOn) : '')})[j.status];
const partsLine = no => { const p = partsOf(no).filter(x => x.stage < 5); if (!p.length) return 'List the parts'; const here = p.filter(x => x.stage === 4).length; return here === p.length ? 'All parts are here' : here ? `${here} of ${p.length} parts here` : `Parts ${PARTS[Math.min(...p.map(x => x.stage))].toLowerCase()}`; };

const VIEW = {
jobs(){
  const all = S.jobs.filter(mayOpen), n = s => all.filter(j => j.status === s).length;
  const q = S.q.toLowerCase();
  const rows = all.filter(j => S.filter === 'all' || (S.filter === 'open' ? j.status !== 'closed' : j.status === S.filter))
    .filter(j => !q || [`ar${j.no}`,person(j.site).name,billName(j),j.address,j.partner,j.ref,j.make,j.model,j.serial,j.type,person(j.site).phone,j.closedOn ? dayName(j.closedOn) : ''].join(' ').toLowerCase().includes(q));
  const chips = [['open',`Open ${all.filter(j => j.status !== 'closed').length}`], ...Object.keys(STATUS).map(s => [s,`${STATUS[s][0]} ${n(s)}`]), ['all','All']];
  return head(S.role === 'office' ? 'Jobs' : 'My jobs', S.role === 'office' ? '' : 'Only your visits and what is assigned to you', S.role === 'office' ? '<button class="go" data-act="go" data-v="new">New job</button>' : '')
  + `<label class="small">Search<input id="q" type="search" value="${esc(S.q)}" placeholder="Name, AR number, partner number, suburb, serial"></label>`
  + `<div class="chips">${chips.map(([v,t]) => `<button data-act="filter" data-v="${v}" aria-pressed="${S.filter === v}">${t}</button>`).join('')}</div>`
  + `<div class="list" id="rows">${rows.map(j => `<a class="item" href="#job-${j.no}"><h3>AR${j.no} ${esc(person(j.site).name)}</h3>${spill(j)}<p>${esc(j.make)} ${esc(low(j.type))}, ${esc(suburb(j.address))}</p><p class="soft small">${isPartner(j) ? esc(j.partner) + ' ' + esc(j.ref) + '. ' : ''}${esc(nextLine(j))}</p></a>${j.status === 'smeg' && S.filter === 'smeg' && S.role === 'office' ? `<button data-act="claimed" data-no="${j.no}" style="margin:10px 0 14px">AR${j.no} is in the claim, close it</button>` : ''}`).join('') || '<p class="soft" style="padding:20px 0">No jobs match. Try another word or tap All.</p>'}</div>`;
},
job(no){
  const j = job(no); if (!j || !mayOpen(j)) return back('jobs','Jobs') + '<h1>That job isn\'t on your list</h1>';
  const s = person(j.site), b = person(j.bill), office = S.role === 'office', vs = visits(no), ps = partsOf(no), other = S.photos.filter(p => p.job === j.no && !['plate','release'].includes(p.kind));
  const act = {book: noFee(j) ? ['The client pays, so the visit waits for the fee in Zoho Books.',[['paid','Fee is paid',1],['msg-received','Message the client']]]
      : [vs.length ? 'Everything is ready for the return visit.' : 'This job can be put on a day.',[['plan','Plan the visit',1], ...(vs.length ? [['msg-arrived','Message the client']] : [])]],
    progress: planned(no) ? [nextLine(j),[['msg-booked','Tell the client the day',1],['plan','Change the day']]] : ['The appliance is with us.',[['wdone','Repaired, book the return',1]]],
    check:[toOrder(no).length ? 'Read the report. The technician needs parts, so make the quote in Zoho Books, or order them if nobody has to agree first.' : 'Read the report and look at the photos, then close the job.',[]],
    approval:[nextLine(j) + '. Mark the answer here.',[['yes','They said yes',1],['no','They said no'],['msg-quote','Quote ready message']]],
    parts:[partsLine(no),[['parts','See the parts',1],['msg-parts','Parts update']]],
    smeg:['Checked and waiting for the monthly SMEG claim.',[['claimed','In the claim, close it',1],['msg-done','Job finished message']]],
    closed:[j.closedAs + (j.closedOn ? ', closed ' + dayName(j.closedOn) : '') + '.',[['msg-done','Send the finished message',1]]]}[j.status];
  return back(office ? 'jobs' : 'day', office ? 'Jobs' : 'My day') + head(`AR${j.no}`, `${esc(j.make)} ${esc(low(j.type))}, ${esc(s.name)}`, spill(j))
  + `<div class="slots">${slot(j,'plate')}${j.partner === 'Azoza' ? slot(j,'release') : ''}</div>`
  + (office ? `<div class="next"><h2>Next step</h2><p>${esc(act[0])}</p>${j.status === 'check' && toOrder(no).length ? `<div class="row fit"><button class="go" data-act="step" data-v="quoted" data-no="${j.no}">Quote is sent</button><button data-act="step" data-v="ordered" data-no="${j.no}">Ordered, no quote needed</button><button data-act="close" data-no="${j.no}">${toSmeg(j) ? 'Checked, to submit to SMEG' : 'Close the job'}</button></div>` : j.status === 'check' ? `<div class="row fit"><button class="go" data-act="close" data-no="${j.no}">${toSmeg(j) ? 'Checked, to submit to SMEG' : 'Close the job'}</button><button data-act="go" data-v="message-${j.no}-done">Job finished message</button></div>` : `<div class="row fit">${act[1].map(([a,t,g]) => `<button class="${g ? 'go' : ''}" data-act="step" data-v="${a}" data-no="${j.no}">${t}</button>`).join('')}</div>`}</div>` : planned(no) ? `<div class="next"><h2>${esc(nextLine(j))}</h2><div class="row fit"><button class="go" data-act="go" data-v="visit-${planned(no).id}">Fill in the visit</button><button data-act="go" data-v="message-${j.no}-way">On my way</button></div></div>` : '')
  + `<div class="jobgrid"><div>
  <section><h2>The problem</h2><p>${esc(j.fault)}</p></section>
  <section><h2>Visits</h2>${vs.map(v => `<div class="log"><div class="row"><b>${esc(dayName(v.date))}</b><span>${esc(v.tech)}</span>${v.result ? pill(v.result, v.result === 'Finished' ? 'ok' : 'warn') : pill('Planned','main')}</div>${v.report ? `<p>${esc(v.report)}</p>` : ''}</div>`).join('') || '<p class="soft">No visits yet.</p>'}</section>
  <section><h2>Parts</h2>${ps.map(p => `<div class="log"><div class="row"><b>${esc(p.name)}</b><span class="soft">${esc(p.code)}</span>${pill(PARTS[p.stage] || 'Fitted', p.stage >= 4 ? 'ok' : 'warn')}</div>${p.wrong ? `<p class="soft small">Wrong part before${p.note ? ': ' + esc(p.note) : ''}</p>` : ''}</div>`).join('') || '<p class="soft">No parts on this job.</p>'}</section>
  <section><h2>Other photos</h2><div class="gallery">${other.map(p => `<button class="slot" data-act="view" data-v="${p.kind}" data-no="${j.no}">${pic(p.kind,j)}<span>${PHOTO[p.kind]}</span></button>`).join('')}<button class="slot empty" data-act="snap" data-v="other" data-no="${j.no}"><span>Add a photo</span></button></div></section></div><div>
  <section><h2>People</h2><dl><dt>At the address</dt><dd>${office ? `<a href="#contact-${s.id}">${esc(s.name)}</a>` : esc(s.name)}<br>${esc(s.phone)}</dd><dt>Address</dt><dd>${esc(j.address)}</dd>${j.gate ? `<dt>Gate code</dt><dd>${esc(j.gate)}<br><span class="soft small">Wiped when the job closes</span></dd>` : ''}<dt>Billing</dt><dd>${office ? `<a href="#contact-${b.id}">${esc(billName(j))}</a>` : esc(billName(j))}</dd><dt>Partner</dt><dd>${esc(j.partner)}${j.ref ? '<br>' + (isSmeg(j) ? 'Ticket ' : '') + esc(j.ref) : ''}</dd><dt>Assessment fee</dt><dd>${feeText(j)}</dd></dl></section>
  <section><h2>Appliance</h2><dl><dt>Make</dt><dd>${esc(j.make || 'Not set')}</dd><dt>Model</dt><dd>${esc(j.model || 'Not set')}</dd><dt>Serial</dt><dd>${esc(j.serial || 'Not set')}</dd></dl></section>
  ${office ? `<section><h2>Zoho Books</h2><p>${esc(j.books || 'Nothing linked yet')}</p></section>
  <section><h2>Messages</h2>${S.messages.filter(m => m.job === j.no).map(m => `<div class="log"><b>${MSG[m.kind][0]}</b><p class="small soft">To ${esc(m.to)}, by ${esc(m.by)}, ${esc(m.at)}</p></div>`).join('') || '<p class="soft">None yet.</p>'}<button class="link" data-act="go" data-v="message-${j.no}-${suggest(j)}">Write a message</button></section>` : ''}</div></div>`;
},
new(){
  const n = S.nj, s = SAMPLES;
  return back('jobs','Jobs') + head('New job','Paste what you got, check it, save it')
  + `<div class="two"><div class="gap"><label>Email, WhatsApp or phone note<textarea id="paste" rows="9" placeholder="Paste the message here">${esc(S.paste)}</textarea></label><div><p class="soft small">Try a sample</p><div class="row">${Object.keys(s).map(k => `<button data-act="sample" data-v="${k}">${k}</button>`).join('')}</div></div><button class="go wide" data-act="read">Fill in the job</button></div>`
  + (n ? `<div class="gap"><p class="note">Check every field before you save.</p>
  ${field('n_name','Contact at the address',n.name)}${field('n_phone','Phone',n.phone,'inputmode="tel"')}${field('n_address','Address of this job',n.address)}${field('n_gate','Gate code, if there is one',n.gate)}
  <label class="tick"><input type="checkbox" id="n_same" ${n.same ? 'checked' : ''} data-act="same">Billing contact is the same person</label>
  ${n.same ? '' : `<label>Billing contact<select id="n_bill">${S.contacts.map(c => `<option value="${c.id}"${c.id === n.bill ? ' selected' : ''}>${esc(c.name)}${company(c.company) ? ', ' + esc(company(c.company).name) : ''}</option>`).join('')}</select></label>`}
  <label>Partner<select id="n_partner">${opt(PARTNERS,n.partner)}</select></label>${field('n_ref','Partner number, such as the SMEG ticket',n.ref)}
  <label>Assessment fee<select id="n_payer"><option value="client"${n.payer === 'client' ? ' selected' : ''}>Client pays before the visit</option><option value="partner"${n.payer === 'partner' ? ' selected' : ''}>None, partner job</option><option value="warranty"${n.payer === 'warranty' ? ' selected' : ''}>None, SMEG warranty</option></select></label>
  <label>Appliance<select id="n_type">${opt(TYPES,n.type)}</select></label>${field('n_make','Make',n.make)}${field('n_model','Model, if you have it',n.model)}
  <label>Problem<textarea id="n_fault" rows="3">${esc(n.fault)}</textarea></label>
  <button class="go wide" data-act="save">Save as AR${S.seq}</button></div>` : '<p class="soft">The job form shows here once you tap Fill in the job. You can also tap it with nothing pasted and type.</p>') + '</div>';
},
planner(){
  const ready = S.jobs.filter(j => j.status === 'book').sort((a,b) => noFee(a) - noFee(b));
  return head('Planner','Pick a day, then add jobs in the order you\'ll drive')
  + `<div class="chips">${DAYS.map(([d,t]) => `<button data-act="day" data-v="${d}" aria-pressed="${S.day === d}">${t} (${S.visits.filter(v => v.date === d).length})</button>`).join('')}</div>`
  + `<div class="plan"><div><h2>To book (${ready.length})</h2>${ready.map(j => `<div class="log"><a href="#job-${j.no}"><b>AR${j.no}</b></a> ${esc(j.make)} ${esc(low(j.type))}<p class="soft small">${esc(j.address)}. ${visits(j.no).length ? 'Return visit' : 'First visit'}</p>${noFee(j) ? pill('Waiting for fee','warn') : ''}<div class="row fit" style="margin-top:8px">${TECHS.map(t => `<button data-act="add" data-v="${t}" data-no="${j.no}">${noFee(j) ? 'Add anyway to' : 'Add to'} ${t}</button>`).join('')}</div></div>`).join('') || '<p class="soft">Nothing is waiting to be booked.</p>'}</div>
  <div class="two">${TECHS.map(t => { const vs = S.visits.filter(v => v.date === S.day && v.tech === t).sort((a,b) => a.order - b.order); return `<div class="day"><h2>${t}, ${esc(DAYS.find(d => d[0] === S.day)[1])}</h2>${vs.map((v,i) => { const j = job(v.job); return `<div class="stop"><i>${i+1}</i><div><a href="#job-${j.no}"><b>AR${j.no}</b></a> ${esc(low(j.type))}<p class="soft small">${esc(suburb(j.address))}, ${esc(person(j.site).name)}</p></div><div class="row">${v.result ? pill(v.result,'ok') : `${i ? `<button data-act="up" data-no="${v.id}" aria-label="Move AR${j.no} earlier">↑</button>` : ''}<button data-act="off" data-no="${v.id}" aria-label="Take AR${j.no} off this day">×</button>`}</div></div>`; }).join('') || '<p class="soft">Nothing planned.</p>'}</div>`; }).join('')}</div></div>`;
},
day(){
  const vs = S.visits.filter(v => v.date === TODAY && v.tech === ME).sort((a,b) => a.order - b.order), td = S.todos.filter(t => t.who === ME);
  return head('My day', dayName(TODAY) + ', ' + ME)
  + vs.map((v,i) => { const j = job(v.job), s = person(j.site), open = partsOf(j.no).filter(p => p.stage === 4); return `<section><div class="row"><b>Stop ${i+1}</b>${v.result ? pill(v.result,'ok') : pill(visits(j.no).length > 1 ? 'Return visit' : 'First visit')}${isPartner(j) ? pill(j.partner,'main') : ''}</div><p class="big" style="margin-top:6px">${esc(j.address)}</p><p>${esc(j.make)} ${esc(low(j.type))}. ${esc(j.fault)}</p><p class="soft">${esc(s.name)}, ${esc(s.phone)}</p>${j.gate ? `<p>Gate code <b>${esc(j.gate)}</b></p>` : ''}${open.length ? `<p class="note good">Take along: ${esc(open.map(p => p.name).join(', '))}</p>` : ''}<div class="row fit" style="margin-top:12px">${v.result ? '' : `<button class="go" data-act="go" data-v="visit-${v.id}">Start the visit</button><button data-act="go" data-v="message-${j.no}-way">On my way</button>`}<button data-act="go" data-v="job-${j.no}">Job history</button></div></section>`; }).join('')
  + `<section><h2>Assigned to me</h2>${td.map(t => `<label class="tick"><input type="checkbox" id="todo${t.id}" data-act="todo" data-no="${t.id}" ${t.done ? 'checked' : ''}><span>${esc(t.text)}${t.job ? ` <a href="#job-${t.job}">AR${t.job}</a>` : ''}</span></label>`).join('')}</section>`;
},
visit(id){
  const v = S.visits.find(x => x.id === +id); if (!v) return back('day','My day') + '<h1>Visit not found</h1>';
  const j = job(v.job), d = S.draft[id] ||= {result:'',why:'Parts needed',report:'',model:j.model,serial:j.serial,parts:[],pname:'',pcode:''};
  return back('day','My day') + head('Visit report', `AR${j.no}, ${esc(j.make)} ${esc(low(j.type))}, ${esc(person(j.site).name)}`)
  + `<div class="gap"><div><h2>Photos</h2><div class="slots">${slot(j,'plate')}${j.partner === 'Azoza' ? slot(j,'release') : ''}${slot(j,'fault')}${slot(j,'other')}</div></div>
  <div class="two">${field('v_model','Model',d.model)}${field('v_serial','Serial number',d.serial)}</div>
  <fieldset><legend>Is the job finished?</legend>${['Finished','Not finished'].map(r => `<label class="tick"><input type="radio" name="res" id="res_${r === 'Finished' ? 'y' : 'n'}" data-act="result" data-v="${r}" ${d.result === r ? 'checked' : ''}>${r}</label>`).join('')}</fieldset>
  ${d.result === 'Not finished' ? `<label>Why not?<select id="v_why" data-act="why">${opt(['Parts needed','Taken to the workshop','Nobody home','Can\'t be repaired'],d.why)}</select></label>` : ''}
  <label>What was wrong and what did you do?<textarea id="v_report" rows="4" placeholder="Say it in your own words">${esc(d.report)}</textarea></label>
  ${d.result === 'Not finished' && d.why === 'Parts needed' ? `<div><h2>Parts needed</h2>${partsOf(j.no).filter(p => p.stage === 4).map(p => `<label class="tick"><input type="checkbox" id="bad${p.id}" data-act="bad" data-no="${p.id}" ${d.bad?.[p.id] ? 'checked' : ''}><span>${esc(p.name)} was the wrong part</span></label>`).join('')}${d.parts.map((p,i) => `<div class="part"><div><b>${esc(p.name)}</b> <span class="soft">${esc(p.code || 'no number yet')}</span></div><button data-act="droppart" data-no="${i}" data-v="${id}" aria-label="Remove ${esc(p.name)}">×</button></div>`).join('')}<div class="two" style="margin-top:10px">${field('v_pname','Part',d.pname)}${field('v_pcode','Part number, if you know it',d.pcode)}</div><button style="margin-top:10px" data-act="addpart" data-v="${id}">Add this part</button></div>` : ''}
  <button class="go wide" data-act="savevisit" data-v="${id}">Save the visit</button></div>`;
},
parts(){
  const list = S.parts.filter(p => p.stage < 5), f = S.partFilter;
  const rows = list.filter(p => f === 'all' || p.stage === +f);
  return head('Parts','Move each part along as it happens')
  + `<div class="chips"><button data-act="pf" data-v="all" aria-pressed="${f === 'all'}">All ${list.length}</button>${PARTS.map((t,i) => `<button data-act="pf" data-v="${i}" aria-pressed="${f === String(i)}">${t} ${list.filter(p => p.stage === i).length}</button>`).join('')}</div>`
  + `<div class="list">${rows.map(p => { const j = job(p.job); return `<div class="part"><div><h3>${esc(p.name)}</h3><p class="soft small">${esc(p.code || 'No part number yet')}. <a href="#job-${j.no}">AR${j.no}</a> ${esc(person(j.site).name)}</p></div>${pill(PARTS[p.stage], p.stage === 4 ? 'ok' : 'warn')}${p.stage < 4 ? `<button data-act="move" data-no="${p.id}" style="grid-column:1/-1;justify-self:start">Mark as ${PARTS[p.stage+1].toLowerCase()}</button>` : `<button data-act="wrong" data-no="${p.id}" style="grid-column:1/-1;justify-self:start">It's the wrong part</button>`}${p.wrong ? `<label class="small" style="grid-column:1/-1">Wrong part before. What was wrong?<input id="note${p.id}" value="${esc(p.note)}" placeholder="Such as: board for the older model"></label>` : ''}</div>`; }).join('') || '<p class="soft" style="padding:20px 0">No parts in this step.</p>'}</div>`;
},
message(no,kind){
  const j = job(no); if (!j || !mayOpen(j)) return back('jobs','Jobs') + '<h1>That job isn\'t on your list</h1>';
  kind = MSG[kind] ? kind : 'received';
  const key = `${no}-${kind}`, d = S.draft['m'+key] ||= {to:defaultTo(j,kind)}; d.text ??= greet(j,kind,d.to);
  const people = [...new Set([j.site,j.bill])], kinds = S.role === 'office' ? Object.keys(MSG) : ['way','done'];
  return back('job-'+no,'AR'+no) + head('Message', `AR${no}, ${esc(j.make)} ${esc(low(j.type))}`)
  + `<div class="chips">${kinds.map(k => `<button data-act="go" data-v="message-${no}-${k}" aria-pressed="${k === kind}">${MSG[k][0]}</button>`).join('')}</div>`
  + `<div class="gap" style="max-width:620px"><fieldset><legend>To</legend>${people.map(p => `<label class="tick"><input type="radio" name="to" id="to${p}" data-act="to" data-no="${p}" data-v="${key}" ${d.to === p ? 'checked' : ''}><span>${esc(person(p).name)}, ${esc(person(p).phone)}<br><span class="soft small">${people.length === 1 ? 'Address and billing contact' : p === j.site ? 'At the address' : 'Billing contact'}</span></span></label>`).join('')}</fieldset>
  <label>Message<textarea id="m_text" rows="11">${esc(d.text)}</textarea></label>
  <button class="go wide" data-act="send" data-v="${key}">Open in WhatsApp</button><p class="soft small">It opens your own WhatsApp with this text filled in, and you press send there. These sample screens only show the step.</p></div>`;
},
people(){
  const p = S.who === 'people';
  return head('People','', p ? '<button data-act="addperson">New contact</button>' : '<button data-act="addcompany">New company</button>')
  + `<div class="chips"><button data-act="who" data-v="people" aria-pressed="${p}">Contacts ${S.contacts.length}</button><button data-act="who" data-v="companies" aria-pressed="${!p}">Companies ${S.companies.length}</button></div><div class="list">`
  + (p ? S.contacts.map(c => { const n = S.jobs.filter(j => j.site === c.id || j.bill === c.id).length; return `<a class="item" href="#contact-${c.id}"><h3>${esc(c.name)}</h3><span class="pill">${n} ${n === 1 ? 'job' : 'jobs'}</span><p>${esc(c.phone)}</p><p class="soft small">${esc(company(c.company)?.name || c.address)}</p></a>`; }).join('')
       : S.companies.map(c => `<a class="item" href="#company-${c.id}"><h3>${esc(c.name)}</h3><span class="pill">${S.contacts.filter(x => x.company === c.id).length} contacts</span><p>${esc(c.phone)}</p><p class="soft small">${esc(c.address)}</p></a>`).join('')) + '</div>';
},
contact(id){
  const c = S.contacts.find(x => x.id === +id); if (!c) return back('people','People') + '<h1>Contact not found</h1>';
  const js = S.jobs.filter(j => j.site === c.id || j.bill === c.id);
  return back('people','People') + head(esc(c.name), company(c.company) ? esc(company(c.company).name) : 'Not linked to a company')
  + `<div class="jobgrid"><div class="gap">${field('k_name','Name',c.name)}${field('k_phone','Phone',c.phone,'inputmode="tel"')}${field('k_email','Email',c.email)}${field('k_address','Address',c.address)}<label>Company, if there is one<select id="k_company"><option value="">None</option>${S.companies.map(x => `<option value="${x.id}"${x.id === c.company ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label><button class="go wide" data-act="savecontact" data-no="${c.id}">Save</button></div>
  <div><section><h2>Jobs</h2>${js.map(j => `<a class="item" style="grid-template-columns:1fr auto" href="#job-${j.no}"><h3>AR${j.no} ${esc(low(j.type))}</h3><span class="pill" style="grid-column:2">${j.site === c.id && j.bill === c.id ? 'Address and billing' : j.site === c.id ? 'At the address' : 'Billing'}</span><p class="soft small" style="grid-column:1/-1">${esc(j.address)}</p></a>`).join('') || '<p class="soft">No jobs yet.</p>'}</section></div></div>`;
},
company(id){
  const c = company(id); if (!c) return back('people','People') + '<h1>Company not found</h1>';
  const cs = S.contacts.filter(x => x.company === c.id), js = S.jobs.filter(j => cs.some(x => x.id === j.bill || x.id === j.site));
  return back('people','People') + head(esc(c.name),'Company')
  + `<div class="jobgrid"><div class="gap">${field('o_name','Company name',c.name)}${field('o_phone','Phone',c.phone,'inputmode="tel"')}${field('o_email','Email for quotes and invoices',c.email)}${field('o_address','Address',c.address)}<label>Notes<textarea id="o_notes" rows="3">${esc(c.notes)}</textarea></label><button class="go wide" data-act="savecompany" data-no="${c.id}">Save</button></div>
  <div><section><h2>Contacts</h2>${cs.map(x => `<div class="log"><a href="#contact-${x.id}"><b>${esc(x.name)}</b></a><p class="soft small">${esc(x.phone)}</p></div>`).join('') || '<p class="soft">Open a contact and choose this company to link them.</p>'}</section>
  <section><h2>Jobs</h2>${js.map(j => `<div class="log row"><a href="#job-${j.no}"><b>AR${j.no}</b></a><span style="flex:1">${esc(low(j.type))}, ${esc(suburb(j.address))}</span>${spill(j)}</div>`).join('') || '<p class="soft">No jobs yet.</p>'}</section></div></div>`;
}};

function suggest(j){ return {book: visits(j.no).length ? 'arrived' : 'received',progress: planned(j.no) ? 'booked' : 'parts',check: toOrder(j.no).length ? 'quote' : 'done',approval:'quote',parts:'parts',smeg:'done',closed:'done'}[j.status]; }
const SAMPLES = {
  'Partner email':{text:'New service request 000123\nCustomer: Thabo Fictional\nTel: 082 555 0199\nAddress: 5 Willow Bend, Fynbos Park\nProduct: Dishwasher DW-DEMO60, in warranty\nFault: Does not fill with water',
    f:{name:'Thabo Fictional',phone:'082 555 0199',address:'5 Willow Bend, Fynbos Park',partner:'SMEG',ref:'000123',payer:'warranty',type:'Dishwasher',make:'SMEG',model:'DW-DEMO60',fault:'Does not fill with water',same:true,bill:1}},
  'WhatsApp':{text:'Hi, it\'s Peter from Milkwood Property Managers. The fridge at 18 Acorn Street, Milkwood is not cold. The tenant is Zanele Pretend, 071 555 0123. It\'s a Defy. Please send us the quote.',
    f:{name:'Zanele Pretend',phone:'071 555 0123',address:'18 Acorn Street, Milkwood',partner:PARTNERS[0],ref:'',payer:'client',type:'Fridge',make:'Defy',model:'',fault:'Not cold',same:false,bill:2}},
  'Phone note':{text:'Mrs Imagined called 083 555 0156, 3 Beacon Hill Seaview, washing machine LG leaking at the front, she pays herself',
    f:{name:'Mrs Imagined',phone:'083 555 0156',address:'3 Beacon Hill, Seaview',partner:PARTNERS[0],ref:'',payer:'client',type:'Washing machine',make:'LG',model:'',fault:'Leaks at the front',same:true,bill:1}}};
function readText(t){
  const hit = Object.values(SAMPLES).find(s => s.text === t); if (hit) return {...hit.f};
  const phone = (t.match(/0\d{2}[ -]?\d{3}[ -]?\d{4}/) || [''])[0];
  const type = TYPES.find(x => t.toLowerCase().includes(x.toLowerCase())) || 'Other';
  const partner = PARTNERS.slice(1).find(p => t.toLowerCase().includes(p.toLowerCase())) || PARTNERS[0];
  return {name:'',phone,address:'',partner,ref:'',payer: partner === PARTNERS[0] ? 'client' : 'partner',type,make:'',model:'',fault:t.trim().slice(0,300),same:true,bill:1};
}

let timer;
const toast = t => { $('toast').textContent = t; $('toast').classList.add('on'); clearTimeout(timer); timer = setTimeout(() => $('toast').classList.remove('on'),3200); };
const go = h => { if (location.hash === '#'+h) draw(true); else location.hash = h; };
const val = id => $(id)?.value ?? '';
const nextId = l => Math.max(0,...l.map(x => x.id)) + 1;
function keepNew(){ if (!S.nj || !$('n_name')) return; Object.assign(S.nj,{name:val('n_name'),phone:val('n_phone'),address:val('n_address'),gate:val('n_gate'),partner:val('n_partner'),ref:val('n_ref'),payer:val('n_payer'),type:val('n_type'),make:val('n_make'),model:val('n_model'),fault:val('n_fault')}); if ($('n_bill')) S.nj.bill = +val('n_bill'); }
function keepVisit(){ const r = route(); if (r[0] !== 'visit') return; const d = S.draft[r[1]]; if (!d || !$('v_report')) return; Object.assign(d,{model:val('v_model'),serial:val('v_serial'),report:val('v_report')}); if ($('v_pname')) { d.pname = val('v_pname'); d.pcode = val('v_pcode'); } }
function keepMsg(){ const r = route(); if (r[0] === 'message' && $('m_text')) S.draft[`m${r[1]}-${r[2]}`].text = val('m_text'); }
// With the last part here, the job can be booked, or goes on in the workshop when the appliance is with us
const again = j => j.shop ? 'progress' : 'book';
const wrongPart = p => { p.stage = 0; p.wrong = (p.wrong || 0) + 1; p.note ||= ''; };

const ACT = {
  as(e){ S.role = e.v; S.filter = 'open'; S.q = ''; go(e.v === 'tech' ? 'day' : 'jobs'); },
  reset(){ S = start(); go('jobs'); toast('Back to the start'); },
  go(e){ go(e.v); }, filter(e){ S.filter = e.v; draw(); }, pf(e){ S.partFilter = e.v; draw(); }, day(e){ S.day = e.v; draw(); }, who(e){ S.who = e.v; draw(); },
  view(e){ const j = job(e.no); $('dlg').innerHTML = `<h2>${PHOTO[e.v]}, AR${j.no}</h2>${pic(e.v,j)}<button class="wide" data-act="shut">Close</button>`; $('dlg').showModal(); },
  shut(){ $('dlg').close(); },
  snap(e){ S.photos.push(F(+e.no,e.v)); draw(); toast(PHOTO[e.v] + ' photo added'); },
  step(e){ const j = job(e.no), a = e.v;
    if (a === 'paid') { j.fee = true; j.books = 'Assessment fee paid'; draw(); toast('The fee is paid, so this job can be booked'); }
    else if (a === 'plan') { const v = planned(j.no); if (v) S.day = v.date; go('planner'); }
    else if (a === 'parts') go('parts'); else if (a === 'claimed') ACT.claimed(e);
    else if (a === 'wdone') { j.shop = false; j.status = 'book'; draw(); toast('Moved to To book, for the return visit'); }
    else if (a === 'quoted') { toOrder(j.no).forEach(p => { p.stage = 1; }); j.status = 'approval'; draw(true); toast('Moved to Waiting for approval'); }
    else if (a === 'ordered') { toOrder(j.no).forEach(p => { p.stage = 3; }); j.status = 'parts'; draw(true); toast('Moved to Waiting for parts'); }
    else if (a === 'yes') { const l = partsOf(j.no).filter(p => p.stage < 4); l.forEach(p => { p.stage = Math.max(p.stage,2); }); j.status = l.length ? 'parts' : again(j); draw(true); toast(`Moved to ${STATUS[j.status][0]}`); }
    else if (a === 'no') { j.closedAs = 'Client declined'; j.status = 'closed'; j.closedOn = TODAY; j.gate = ''; j.shop = false; draw(true); toast('Closed, client declined'); }
    else if (a.startsWith('msg-')) go(`message-${j.no}-${a.slice(4)}`); },
  close(e){ const j = job(e.no); j.closedAs ||= 'Repaired'; j.shop = false; if (toSmeg(j)) j.status = 'smeg'; else { j.status = 'closed'; j.closedOn = TODAY; j.gate = ''; } draw(true); toast(toSmeg(j) ? 'Moved to To submit to SMEG' : 'Job closed'); },
  sample(e){ keepNew(); S.paste = SAMPLES[e.v].text; S.nj = null; draw(); },
  read(){ S.paste = val('paste'); S.nj = readText(S.paste); draw(); $('n_name')?.focus(); },
  same(){ keepNew(); S.nj.same = $('n_same').checked; draw(); },
  save(){ keepNew(); const n = S.nj; if (!n.name.trim() || !n.address.trim()) { toast('Fill in the contact and the address first'); return; }
    const c = {id:nextId(S.contacts),name:n.name.trim(),phone:n.phone,email:'',address:n.address,company:null}; S.contacts.push(c);
    const partner = n.payer !== 'client', no = S.seq++;
    S.jobs.unshift(J(no, 'book', c.id, n.same ? c.id : n.bill, n.type, n.make, n.model, '', n.partner, n.ref, partner ? 'partner' : 'client', n.fault, n.address, {warranty:n.payer === 'warranty',gate:(n.gate || '').trim()}));
    S.nj = null; S.paste = ''; go('job-' + no); toast(partner ? 'Saved, you can book it' : 'Saved, waiting for the fee'); },
  add(e){ const j = job(e.no), day = S.visits.filter(v => v.date === S.day && v.tech === e.v); S.visits.push(V(nextId(S.visits),j.no,S.day,e.v,Math.max(0,...day.map(v => v.order)) + 1)); j.status = 'progress'; draw(); toast(`AR${j.no} is on ${dayName(S.day)} with ${e.v}`); },
  up(e){ const v = S.visits.find(x => x.id === +e.no), l = S.visits.filter(x => x.date === v.date && x.tech === v.tech).sort((a,b) => a.order - b.order), p = l[l.indexOf(v)-1]; if (p) [v.order,p.order] = [p.order,v.order]; draw(); },
  off(e){ const v = S.visits.find(x => x.id === +e.no); S.visits.splice(S.visits.indexOf(v),1); job(v.job).status = 'book'; draw(); toast(`AR${v.job} is back in To book`); },
  todo(e){ const t = S.todos.find(x => x.id === +e.no); t.done = !t.done; draw(); },
  result(e){ keepVisit(); S.draft[route()[1]].result = e.v; draw(); }, why(){ keepVisit(); S.draft[route()[1]].why = val('v_why'); draw(); },
  addpart(e){ keepVisit(); const d = S.draft[e.v]; if (!d.pname.trim()) { toast('Type the part first'); return; } d.parts.push({name:d.pname.trim(),code:d.pcode.trim()}); d.pname = d.pcode = ''; draw(); },
  droppart(e){ keepVisit(); S.draft[e.v].parts.splice(+e.no,1); draw(); },
  savevisit(e){ keepVisit(); const v = S.visits.find(x => x.id === +e.v), d = S.draft[e.v], j = job(v.job);
    if (d.pname.trim()) { d.parts.push({name:d.pname.trim(),code:d.pcode.trim()}); d.pname = d.pcode = ''; }
    const need = d.result === 'Not finished' && d.why === 'Parts needed';
    if (!d.result) { toast('Choose Finished or Not finished'); return; } if (!d.report.trim()) { toast('Write what you found first'); return; } const bad = partsOf(j.no).filter(p => d.bad?.[p.id] && p.stage === 4);
    if (need && !d.parts.length && !bad.length) { toast('Add at least one part'); return; }
    v.result = d.result; v.report = d.report.trim(); j.model = d.model; j.serial = d.serial;
    if (d.result === 'Finished') { j.status = 'check'; j.closedAs = 'Repaired'; j.shop = false; partsOf(j.no).forEach(p => { if (p.stage === 4) p.stage = 5; }); }
    else if (need) { j.status = 'check'; bad.forEach(wrongPart); d.parts.forEach(p => S.parts.push(P(nextId(S.parts),j.no,p.name,p.code,0))); }
    else if (d.why === 'Taken to the workshop') { j.status = 'progress'; j.shop = true; } else if (d.why === 'Nobody home') j.status = 'book'; else { j.status = 'check'; j.closedAs = 'Can\'t be repaired'; }
    delete S.draft[e.v]; go('day'); toast('Saved, the office can see it'); },
  wrong(e){ const p = S.parts.find(x => x.id === +e.no), j = job(p.job); wrongPart(p); if (j.status === 'book') j.status = 'parts'; draw(); toast(`${p.name} is back in Needed. Add a note on what was wrong.`); },
  bad(e){ keepVisit(); const d = S.draft[route()[1]]; d.bad ||= {}; d.bad[e.no] = !d.bad[e.no]; draw(); },
  move(e){ const p = S.parts.find(x => x.id === +e.no), j = job(p.job); p.stage++; const open = partsOf(p.job).filter(x => x.stage < 5);
    if (open.every(x => x.stage === 4) && ['approval','parts'].includes(j.status)) { j.status = again(j); toast(`All parts for AR${j.no} are here. It's in ${STATUS[j.status][0]}.`); }
    else if (open.every(x => x.stage >= 2) && ['check','approval'].includes(j.status)) { j.status = 'parts'; toast(`AR${j.no} moved to Waiting for parts`); }
    else if (open.every(x => x.stage >= 1) && j.status === 'check') { j.status = 'approval'; toast(`AR${j.no} moved to Waiting for approval`); } else toast(`${p.name}: ${PARTS[p.stage].toLowerCase()}`); draw(); },
  to(e){ const d = S.draft['m'+e.v], j = job(e.v.split('-')[0]), kind = e.v.split('-')[1]; const old = greet(j,kind,d.to); keepMsg(); const clean = d.text === old; d.to = +e.no; if (clean) d.text = greet(j,kind,d.to); else d.text = d.text.replace(/^Hi [^,]+,/, `Hi ${firstName(person(d.to).name)},`); draw(); },
  send(e){ keepMsg(); const [no,kind] = e.v.split('-'), d = S.draft['m'+e.v]; S.messages.unshift({job:+no,kind,to:person(d.to).name,by:S.role === 'office' ? 'Office' : ME,at:'today',text:d.text}); delete S.draft['m'+e.v]; go('job-'+no); toast('WhatsApp would open here. Noted on the job.'); },
  claimed(e){ const j = job(e.no); j.status = 'closed'; j.closedOn = TODAY; j.gate = ''; draw(); toast(`AR${j.no} is in the claim and closed`); },
  addperson(){ const c = {id:nextId(S.contacts),name:'New contact',phone:'',email:'',address:'',company:null}; S.contacts.push(c); go('contact-'+c.id); },
  addcompany(){ const c = {id:nextId(S.companies),name:'New company',phone:'',email:'',address:'',notes:''}; S.companies.push(c); go('company-'+c.id); },
  savecontact(e){ const c = S.contacts.find(x => x.id === +e.no); Object.assign(c,{name:val('k_name').trim() || c.name,phone:val('k_phone'),email:val('k_email'),address:val('k_address'),company:+val('k_company') || null}); draw(); toast('Saved'); },
  savecompany(e){ Object.assign(company(e.no),{name:val('o_name').trim() || company(e.no).name,phone:val('o_phone'),email:val('o_email'),address:val('o_address'),notes:val('o_notes')}); draw(); toast('Saved'); }
};

const route = () => { const h = (location.hash || '').slice(1).split('-'); return VIEW[h[0]] ? h : [S.role === 'tech' ? 'day' : 'jobs']; };
const PARENT = {job:'jobs',new:'jobs',message:'jobs',visit:'day',contact:'people',company:'people'};
const TECH_OK = ['day','visit','jobs','job','message'];
function draw(top){
  let r = route(); if (S.role === 'tech' && !TECH_OK.includes(r[0])) r = ['day'];
  if (S.role === 'office' && ['day','visit'].includes(r[0])) S.role = 'tech';
  const at = document.activeElement?.id, y = scrollY;
  $('asOffice').setAttribute('aria-pressed', S.role === 'office'); $('asTech').setAttribute('aria-pressed', S.role === 'tech');
  const here = PARENT[r[0]] || r[0];
  $('nav').innerHTML = '<strong>Happy Appliances</strong>' + TABS[S.role].map(([v,t]) => `<a href="#${v}" ${here === v ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[v]}</svg>${t}</a>`).join('');
  $('main').innerHTML = VIEW[r[0]](...r.slice(1));
  if (top) { scrollTo(0,0); $('main').focus({preventScroll:true}); } else { scrollTo(0,y); if (at) $(at)?.focus({preventScroll:true}); }
  save();
}
const onAct = ev => { const t = ev.target.closest('[data-act]'); if (!t) return; const box = t.matches('input,select'); if (ev.type === (box ? 'change' : 'click')) ACT[t.dataset.act]({v:t.dataset.v,no:t.dataset.no}); };
document.addEventListener('click',onAct); document.addEventListener('change',onAct);
document.addEventListener('input', ev => {
  if (ev.target.id === 'q') { S.q = ev.target.value; const c = ev.target.selectionStart; draw(); const q = $('q'); q.focus(); try { q.setSelectionRange(c,c); } catch {} return; }
  const np = /^note(\d+)$/.exec(ev.target.id); if (np) S.parts.find(p => p.id === +np[1]).note = ev.target.value;
  if (ev.target.id === 'paste') S.paste = ev.target.value;
  keepNew(); keepVisit(); keepMsg(); save();
});
addEventListener('hashchange', () => draw(true));
const hot = window.claude?.hot;
const save = () => { try { hot?.snapshot?.(() => ({v:4,S})); } catch {} };
// A page left open from an earlier version keeps what was tried in it
const older = o => { o.jobs.forEach(j => {
  const claimed = j.claim === 'done' || (j.claim === undefined && j.claimMonth);
  if (j.status === 'closed' && j.partner === 'SMEG' && j.warranty && !claimed) j.status = 'smeg';
  if (j.status === 'closed') j.closedOn = TODAY;
  for (const k of ['claim','claimMonth','closedMonth','portal']) delete j[k]; }); return o; };
const eight = o => { o.jobs.forEach(j => { if (j.status === 'workshop') j.shop = true; j.status = {fee:'book',ready:'book',booked:'progress',workshop:'progress'}[j.status] || j.status; }); if (o.filter !== 'all' && !STATUS[o.filter]) o.filter = 'open'; return o; };
const boot = d => { if (d && d.S && [1,2,3,4].includes(d.v)) { S = d.v < 3 ? older(d.S) : d.S; if (d.v < 4) S = eight(S); } draw(); };
if (hot?.ready) hot.ready(boot); else boot(hot?.data);
}
