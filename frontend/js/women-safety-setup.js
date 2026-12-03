(() => {
  let activePromise=null;
  const phonePattern=/^\+?[0-9][0-9\s-]{6,18}$/;
  const cleanContacts=items=>(Array.isArray(items)?items:[]).map(item=>({
    name:String(item?.name||''),
    phone:String(item?.phone||''),
    relation:String(item?.relation||'')
  }));
  function getDialog(){
    let dialog=document.getElementById('womenSafetySetupDialog');
    if(dialog)return dialog;
    dialog=document.createElement('dialog');
    dialog.id='womenSafetySetupDialog';
    dialog.className='women-safety-dialog';
    dialog.setAttribute('aria-labelledby','womenSafetySetupTitle');
    dialog.innerHTML=`
      <section class="women-safety-setup-card">
        <div class="women-safety-setup-head">
          <div><p class="eyebrow">DRIVE · WOMEN SAFETY</p><h2 id="womenSafetySetupTitle">Set up emergency contacts</h2></div>
          <button type="button" class="button button-outline button-small" id="womenSafetyClose" aria-label="Close setup">×</button>
        </div>
        <p class="muted">Add up to five people you trust. You can enable Women Safety without adding contacts, or update this list later from your dashboard.</p>
        <div class="women-safety-setup-note">When you book a Women Safety ride, DRIVE starts live-trip monitoring and prepares a private live-location link for your saved contacts. You must share the link yourself. <strong>Demo mode: SMS/WhatsApp is not sent automatically.</strong></div>
        <div class="women-safety-contact-toolbar"><strong>Emergency contacts</strong><span class="muted small" id="womenSafetyContactCount">0 of 5 contacts</span></div>
        <div class="women-safety-contact-list" id="womenSafetyContactRows"></div>
        <button type="button" class="button button-outline button-small" id="womenSafetyAddContact">+ Add contact</button>
        <p class="message women-safety-setup-message" id="womenSafetySetupMessage" role="status" aria-live="polite"></p>
        <div class="women-safety-setup-actions">
          <button type="button" class="button button-outline" id="womenSafetyCancel">Cancel</button>
          <button type="button" class="button button-outline" id="womenSafetySkip">Enable without changing contacts</button>
          <button type="button" class="button button-dark" id="womenSafetySave">Save contacts & enable</button>
        </div>
      </section>`;
    document.body.appendChild(dialog);
    return dialog;
  }
  function open({settings={}}={}){
    if(activePromise)return activePromise;
    const dialog=getDialog();
    let contacts=cleanContacts(settings.emergencyContacts);
    const rows=dialog.querySelector('#womenSafetyContactRows');
    const count=dialog.querySelector('#womenSafetyContactCount');
    const message=dialog.querySelector('#womenSafetySetupMessage');
    const add=dialog.querySelector('#womenSafetyAddContact');
    const save=dialog.querySelector('#womenSafetySave');
    const skip=dialog.querySelector('#womenSafetySkip');
    const cancel=dialog.querySelector('#womenSafetyCancel');
    const close=dialog.querySelector('#womenSafetyClose');
    const render=()=>{
      rows.replaceChildren();
      if(!contacts.length){
        const empty=document.createElement('p');
        empty.className='muted small';
        empty.textContent='No emergency contacts saved yet. Add one or more people if you wish.';
        rows.appendChild(empty);
      }
      contacts.forEach((contact,index)=>{
        const row=document.createElement('div');
        row.className='women-safety-contact-row';
        const fields=[
          ['Name','name','text','Full name'],
          ['Phone','phone','tel','+8801XXXXXXXXX'],
          ['Relationship (optional)','relation','text','Family, friend…']
        ];
        fields.forEach(([label,key,type,placeholder])=>{
          const wrap=document.createElement('div');
          wrap.className='women-safety-contact-field';
          const caption=document.createElement('label');
          caption.textContent=label;
          const input=document.createElement('input');
          input.type=type;
          input.maxLength=key==='name'?80:key==='phone'?20:40;
          input.placeholder=placeholder;
          input.value=contact[key]||'';
          input.autocomplete=key==='phone'?'tel':'off';
          input.addEventListener('input',()=>{contacts[index][key]=input.value;});
          wrap.append(caption,input);
          row.appendChild(wrap);
        });
        const remove=document.createElement('button');
        remove.type='button';
        remove.className='button button-outline button-small women-safety-remove';
        remove.textContent='Remove';
        remove.setAttribute('aria-label','Remove '+(contact.name||'contact'));
        remove.addEventListener('click',()=>{contacts.splice(index,1);render();});
        row.appendChild(remove);
        rows.appendChild(row);
      });
      count.textContent=contacts.length+' of 5 contacts';
      add.disabled=contacts.length>=5;
      save.disabled=contacts.length>5;
      if(contacts.length>5){
        message.textContent='You have more than five saved contacts. Remove at least '+(contacts.length-5)+' before saving the new list.';
        message.className='message error women-safety-setup-message';
      }else{
        message.textContent='';
        message.className='message women-safety-setup-message';
      }
    };
    activePromise=new Promise(resolve=>{
      let settled=false;
      const cleanup=()=>{
        add.onclick=null;save.onclick=null;skip.onclick=null;cancel.onclick=null;close.onclick=null;
        dialog.removeEventListener('cancel',handleCancel);
        dialog.removeEventListener('click',handleBackdrop);
        activePromise=null;
      };
      const finish=value=>{
        if(settled)return;
        settled=true;
        if(dialog.open)dialog.close();
        cleanup();
        resolve(value);
      };
      const handleCancel=event=>{event.preventDefault();finish(null);};
      const handleBackdrop=event=>{if(event.target===dialog)finish(null);};
      const persist=async includeContacts=>{
        const cleaned=cleanContacts(contacts).map(item=>({
          name:item.name.trim(),phone:item.phone.trim(),relation:item.relation.trim()
        }));
        if(includeContacts&&cleaned.length>5){
          message.textContent='Please remove contacts until five or fewer remain.';
          message.className='message error women-safety-setup-message';
          return;
        }
        if(includeContacts&&cleaned.some(item=>!item.name||!phonePattern.test(item.phone))){
          message.textContent='Each contact needs a name and a valid phone number.';
          message.className='message error women-safety-setup-message';
          return;
        }
        save.disabled=true;skip.disabled=true;add.disabled=true;
        try{
          const body={
            womenSafetyEnabled:true,
            preferVerifiedDrivers:settings.preferVerifiedDrivers!==false
          };
          if(includeContacts)body.emergencyContacts=cleaned;
          const result=await driveRequest('/safety/settings',{method:'PUT',body:JSON.stringify(body)});
          finish(result);
        }catch(error){
          message.textContent=error.message||'Women Safety settings could not be saved.';
          message.className='message error women-safety-setup-message';
        }finally{
          if(dialog.open){save.disabled=contacts.length>5;skip.disabled=false;add.disabled=contacts.length>=5;}
        }
      };
      add.onclick=()=>{
        if(contacts.length>=5)return;
        contacts.push({name:'',phone:'',relation:''});
        render();
      };
      save.onclick=()=>persist(true);
      skip.onclick=()=>persist(false);
      cancel.onclick=()=>finish(null);
      close.onclick=()=>finish(null);
      dialog.addEventListener('cancel',handleCancel);
      dialog.addEventListener('click',handleBackdrop);
      render();
      dialog.showModal();
    });
    return activePromise;
  }
  window.driveOpenWomenSafetySetup=open;
})();