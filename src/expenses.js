import { money, escapeHtml as e, utcDay } from './domain.js';

const categories=['Rent','Payroll','Utilities','Marketing','Bank fees','Other'];
export function expensesModule({S,modal,button,load,render,notify}) {
  let rows=[],error='',page=0,more=false,pending=null,range='';
  const key=()=>`campus-pending-expense:${S.session.user.id}`;
  function remember(value){pending=value;if(value)localStorage.setItem(key(),JSON.stringify(value));else localStorage.removeItem(key());}
  async function refresh(){
    const nextRange=`${S.from}:${S.to}`;if(range!==nextRange){page=0;range=nextRange;}
    pending=JSON.parse(localStorage.getItem(key())||'null');
    const result=await S.client.from('operating_expenses').select('*').gte('incurred_on',S.from).lte('incurred_on',S.to)
      .order('incurred_on',{ascending:false}).order('created_at',{ascending:false}).order('id').range(page*20,page*20+20);
    error=result.error?.message||'';
    if(!error){rows=result.data.slice(0,20);more=result.data.length>20;}
  }
  function view(){
    if(error)return `<section class="panel expense-panel"><h2>Operating expense setup needed</h2><p>If not yet installed, apply 009_inventory_returns_exchanges.sql, then 011_financial_reporting_expenses.sql. Do not rerun a migration already applied. If installed, check the error and connection.</p><p>${e(error)}</p></section>`;
    return `<section class="panel expense-panel"><div class="panel-heading"><div><h2>Operating expenses</h2><p>${e(S.from)} through ${e(S.to)} · active total ${money(S.report.operating_expenses)} · page ${page+1}</p></div>${button('Record expense','ex-new','primary',pending?'disabled':'')}</div>
      <p>Record rent, payroll and other overhead when incurred. Supplier inventory bills and their payments belong in Purchasing. This records business activity; it does not transfer money.</p>
      ${pending?`<div class="pending-note">An expense request is awaiting confirmation. ${button('Retry / confirm expense','ex-retry','secondary')}</div>`:''}
      <div class="table-wrap"><table><thead><tr><th>DATE (UTC)</th><th>CATEGORY / DESCRIPTION</th><th>AMOUNT</th><th>REFERENCE</th><th>STATUS / AUDIT</th><th></th></tr></thead><tbody>${rows.map(r=>`<tr><td>${e(r.incurred_on)}</td><td><strong>${e(r.category)}</strong><small>${e(r.description)}</small></td><td>${money(r.amount)}</td><td>${e(r.reference||'—')}</td><td>${r.voided_at?`<span class="badge warning">Voided</span><small>${e(r.void_reason)} · ${e(r.voided_at.slice(0,10))}</small>`:`<span class="badge">Active</span>`}<small>By ${e(r.created_by.slice(0,8))} · ${e(r.created_at.slice(0,10))}</small></td><td>${!r.voided_at?button('Void / correct',`ex-void:${r.id}`,'small-button',pending?'disabled':''):''}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">No expenses in this report range.</td></tr>'}</tbody></table></div>
      <div class="dialog-actions">${button('Previous expenses','ex-prev','secondary',page?'':'disabled')}${button('Next expenses','ex-next','secondary',more?'':'disabled')}</div></section>`;
  }
  function open(html){modal.innerHTML=html;if(!modal.open)modal.showModal();}
  const head=title=>`<div class="dialog-heading"><h2>${title}</h2>${button('×','close','icon-button','aria-label="Close dialog"')}</div>`;
  function recordDialog(){
    if(pending)throw new Error('Confirm the saved expense request first.');
    open(`${head('Record operating expense')}<form id="expense-form"><label>Date incurred (UTC)<input name="incurred" type="date" value="${utcDay()}" max="${utcDay()}" required></label><label>Category<select name="category">${categories.map(x=>`<option>${x}</option>`).join('')}</select></label><label>Description<input name="description" minlength="3" maxlength="240" required></label><label>Amount ($)<input name="amount" type="number" min="0.01" max="999999999999.99" step="0.01" required></label><label>Reference (optional)<input name="reference" maxlength="120"></label><p class="hint">This reduces modeled operating profit on the selected incurred date. It does not change sales, COGS, or inventory. Use Void / correct for errors; the original record stays in the audit trail.</p><button class="primary wide">Record expense</button></form>`);
  }
  function voidDialog(id){
    if(pending)throw new Error('Confirm the saved expense request first.');
    const row=rows.find(x=>x.id===id);if(!row||row.voided_at)throw new Error('Refresh the expense list first.');
    open(`${head('Void operating expense')}<p>${money(row.amount)} · ${e(row.category)} · ${e(row.description)}</p><form id="expense-void-form" data-id="${id}"><label>Correction reason<textarea name="reason" minlength="3" maxlength="240" required></textarea></label><p class="hint">The original record and reason are kept. Voiding excludes this expense from reports, including its original incurred period. Record a corrected expense separately if needed.</p><button class="primary wide">Confirm void</button></form>`);
  }
  async function send(){
    if(!pending)return;S.busy=true;
    try{
      const {error:err}=await S.client.rpc(pending.name,pending.args);
      if(err){if(err.code&&/^(P0001|22...|23...)$/.test(err.code))remember(null);throw err;}
      remember(null);modal.close();page=0;await load();await refresh();render();notify('Expense records and financial report updated.');
    }catch(err){render();throw err;}finally{S.busy=false;}
  }
  async function submit(form){
    if(pending)throw new Error('Confirm the saved request first.');
    const data=new FormData(form);
    if(form.id==='expense-form'){
      const amount=Number(data.get('amount'));
      if(!Number.isFinite(amount)||amount<=0)throw new Error('Enter a positive expense amount.');
      remember({name:'record_operating_expense',args:{p_id:crypto.randomUUID(),p_incurred_on:data.get('incurred'),p_category:data.get('category'),p_description:data.get('description'),p_amount:amount,p_reference:data.get('reference')||null}});
    }else remember({name:'void_operating_expense',args:{p_id:form.dataset.id,p_reason:data.get('reason')}});
    modal.close();render();await send();
  }
  async function action(name,id){
    if(name==='ex-new')recordDialog();
    else if(name==='ex-void')voidDialog(id);
    else if(name==='ex-retry')await send();
    else if(name==='ex-prev'||name==='ex-next'){page+=name==='ex-next'?1:-1;await refresh();render();}
  }
  function reset(){rows=[];error='';page=0;more=false;pending=null;range='';}
  return{view,refresh,submit,action,reset};
}
