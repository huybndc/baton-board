import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { actionForKey, choices, deviceNames, devices, matchesQuery, reviewApi, shortName, statusNames, variants, type ReviewList, type ReviewTask } from "../lib/mockups";
import { MockupReply, type Draft } from "./MockupReply";
import { MockupPreview, Status } from "./MockupPreview";
import { MockupTools, type ToolMode } from "./MockupTools";
import { Glyph } from "./Glyph";
import "./mockupReview.css";

const mobileQuery = "(max-width:767px)";
const getGroup = (task: ReviewTask) => task.group || task.project;
const remaining = { all:"Tất cả", wait:"Chờ duyệt", change:"Cần sửa", ok:"Đã duyệt", hidden:"Đã ẩn" };

function usePhoneLayout() {
  const [phone,setPhone]=useState(()=>matchMedia(mobileQuery).matches);
  useEffect(()=>{
    const media=matchMedia(mobileQuery);
    const viewport=window.visualViewport;
    const shell=document.querySelector<HTMLElement>(".ln-app.on-mockups")!;
    function resize() {
      setPhone(media.matches);
      if (viewport && media.matches) {
        shell.style.setProperty("--review-height",Math.floor(viewport.height)+"px");
        shell.style.setProperty("--review-top",Math.floor(viewport.offsetTop)+"px");
      }
    }
    resize();
    media.addEventListener("change",resize);
    viewport?.addEventListener("resize",resize);
    viewport?.addEventListener("scroll",resize);
    return ()=>{
      media.removeEventListener("change",resize);
      viewport?.removeEventListener("resize",resize);
      viewport?.removeEventListener("scroll",resize);
      shell.style.removeProperty("--review-height");
      shell.style.removeProperty("--review-top");
    };
  },[]);
  return phone;
}

export function MockupReview() {
  const phone=usePhoneLayout();
  const [params,setParams]=useSearchParams();
  const done=params.get("scope")==="done";
  const requested=params.get("viec");
  const [data,setData]=useState<ReviewList>();
  const [reload,setReload]=useState(0);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [filter,setFilter]=useState<keyof typeof remaining>("all");
  const [query,setQuery]=useState("");
  const [folded,setFolded]=useState<string[]>([]);
  const [device,setDevice]=useState<typeof devices[number]>("all");
  const [tool,setTool]=useState<ToolMode>();
  const [zoom,setZoom]=useState(false);
  const [collapsed,setCollapsed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [drafts,setDrafts]=useState<Record<string,Draft>>({});
  const undoAction=useRef<(() => void) | null>(null);
  const alive=useRef(true);
  const root=useRef<HTMLElement>(null);

  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false;};
  },[]);
  useEffect(()=>{
    const ac=new AbortController();
    setLoading(true);
    setError("");
    reviewApi<ReviewList>(done?"?scope=all":"?scope=open",{signal:ac.signal}).then(result=>{
      if (!ac.signal.aborted) setData(result);
    }).catch(e=>{
      if (!ac.signal.aborted) setError(e instanceof TypeError?"Không kết nối được với Baton.":e.message);
    }).finally(()=>{if (!ac.signal.aborted) setLoading(false);});
    return ()=>ac.abort();
  },[done,reload]);

  const tasks=(done ? data?.done : data?.open) ?? [];
  const shown=tasks.filter(t => (filter==="hidden" ? t.hidden : !t.hidden && (filter==="all" || t.status===filter))
    && matchesQuery(getGroup(t)+" "+t.name,query));
  const groups=new Map<string,ReviewTask[]>();
  for (const t of shown) {
    const group=getGroup(t);
    if (!groups.has(group)) groups.set(group,[]);
    groups.get(group)!.push(t);
  }
  const selected=shown.find(t=>t.id===requested);
  const task=selected ?? (!phone ? shown[0] : undefined);
  const available=task?.files ?? [];
  const matching=available.filter(f=>device==="all" || f.device===device);
  const file=matching.find(f=>f.id===params.get("file")) ?? matching[0];
  const writable=!!data?.auth.canWrite && !done && !loading;
  const locked=busy || loading;
  const pair=task ? variants([...task.files,...(task.hiddenFiles ?? [])]) : [];
  const hasPair=pair.length===2;
  const draft=task && drafts[task.id] || {note:"",choice:hasPair?null:choices[2]};
  const taskId=task?.id;
  const date = task?.name.match(/\((\d+)-(\d+)\)$/)?.slice(1).join("/");
  useEffect(()=>{
    setTool(undefined); setZoom(false); setBusy(false);
    setNotice(""); undoAction.current=null;
  },[taskId]);
  useEffect(()=>{
    if (!notice) return;
    const timer=setTimeout(()=>{setNotice("");undoAction.current=null;},5000);
    return ()=>clearTimeout(timer);
  },[notice]);

  function open(item?:ReviewTask, id?:string, replace=false) {
    if (busy) return;
    const next=new URLSearchParams();
    if (done) next.set("scope","done");
    if (item) next.set("viec",item.id);
    if (id) next.set("file",id);
    else setDevice("all");
    setParams(next,{replace});
  }
  function select(id:string) {open(task,id,true);}
  function move(delta:number) {
    if (!file || !matching.length || locked) return;
    const i=matching.indexOf(file);
    select(matching[(i+delta+matching.length)%matching.length].id);
  }
  function switchScope(completed:boolean) {
    if (busy || completed===done) return;
    setQuery(""); setFilter("all"); setDevice("all"); setFolded([]);
    setParams(completed?{scope:"done"}:{});
  }
  function replaceTask(next:ReviewTask) {
    if (!alive.current) return;
    setData(prev=>prev && {...prev,open:prev.open.map(t=>t.id===next.id ? next:t)});
    // The selected filename acquires a prefix on approval, but its device code survives.
    const changed=file && next.files.find(f=>f.code===file.code);
    if (changed && changed.id!==file.id) {
      setParams({viec:next.id,file:changed.id},{replace:true});
    }
  }
  async function mutate(path:string,body:unknown,message:string,remove=false) {
    if (busy || !writable) return false;
    setBusy(true); setError(""); setNotice(""); undoAction.current=null;
    try {
      const result=await reviewApi<{task:ReviewTask}>(path,{method:remove?"DELETE":"POST",body});
      if (!alive.current) return true;
      replaceTask(result.task);
      setNotice(message);
      return true;
    } catch(e) {
      setError(e instanceof Error?e.message:"Chưa lưu được.");
      return false;
    } finally { if(alive.current)setBusy(false); }
  }
  async function hide() {
    if (!file) return;
    const path="/files/"+file.id+"/hidden";
    if (await mutate(path,{hidden:true},"Đã ẩn file"))
      undoAction.current=()=>void mutate(path,{hidden:false},"Đã hiện lại file");
  }
  function toggleApproval() {
    if (file) void mutate("/files/"+file.id+"/approve",{expectedName:file.name},file.approved?"Đã bỏ duyệt":"Đã duyệt",file.approved);
  }
  useEffect(()=>{
    function keyboard(e:KeyboardEvent) {
      if (tool || e.defaultPrevented) return;
      const editing=e.target instanceof HTMLElement && (e.target.isContentEditable || !!e.target.closest("input,textarea,select"));
      if (e.key==="Escape" && zoom) {setZoom(false);return;}
      if (editing || (e.key===" " && e.target instanceof HTMLElement && e.target.closest("a,button"))) return;
      const key=actionForKey(e);
      if (!key || !task || (locked && key!=="z")) return;
      e.preventDefault();
      if (key==="z") {root.current?.querySelector<HTMLButtonElement>(".mr-undo")?.click();return;}
      if (key==="arrowleft"||key==="arrowright") move(key==="arrowleft"?-1:1);
      else if (key===" " && file) setZoom(z=>!z);
      else if (zoom) return;
      else if (key==="arrowup" || key==="arrowdown") open(shown[(shown.indexOf(task)+(key==="arrowup"?-1:1)+shown.length)%shown.length],undefined,true);
      else if (key==="s" || key==="d") {
        setCollapsed(false);
        requestAnimationFrame(()=>root.current?.querySelector<HTMLElement>(key==="d" && hasPair ? '[role="radio"][aria-checked=true]' : "#mr-memo")?.focus());
      } else setDevice(devices[Number(key)]);
    }
    document.addEventListener("keydown",keyboard);
    return ()=>document.removeEventListener("keydown",keyboard);
  });

  const more=<button className="mr-icon" aria-label="Tuỳ chọn xem và duyệt" disabled={locked || !task} onClick={()=>setTool("more")}><Glyph name="Ellipsis"/></button>;
  const refresh=<button className="mr-icon" aria-label="Tải lại UI Lab" title="Tải lại UI Lab" disabled={locked} onClick={()=>setReload(n=>n+1)}><Glyph name="RefreshCw"/></button>;
  const queue=<aside className="mr-queue" aria-label="Danh sách việc">
    <div className="mr-filters">
      <div className="mr-switch">{["Đang làm","Đã xong"].map((name,i)=><button key={name} disabled={busy} aria-pressed={done===!!i} onClick={()=>switchScope(!!i)}>{name}</button>)}</div>
      <label className="mr-search"><Glyph name="Search"/><input type="search" aria-label="Tìm việc" placeholder="Tìm việc" value={query} disabled={busy} onChange={e=>{setQuery(e.target.value);setFolded([]);}}/></label>
      <div className="mr-filter-line">
        <label><Glyph name="ListFilter"/>{remaining[filter]} {shown.length}
          <select aria-label="Lọc theo trạng thái" value={filter} disabled={busy} onChange={e=>setFilter(e.target.value as keyof typeof remaining)}>
            {Object.entries(remaining).filter(([id])=>!done||id==="all").map(([id,text])=><option key={id} value={id}>{text}</option>)}
          </select>
        </label>{refresh}
      </div>
    </div>
    {[...groups].map(([group,items])=>{
      const closed=folded.includes(group);
      return <div key={group}>
        <button className="mr-folder" onClick={()=>setFolded(closed?folded.filter(g=>g!==group):[...folded,group])} aria-expanded={!closed}>
          <Glyph name={closed?"ChevronRight":"ChevronDown"}/><Glyph name={closed?"FolderClosed":"FolderOpen"}/><b>{group}</b><span>{items.length}</span>
        </button>
        {!closed && items.map(t=>{
          const first=t.files[0]?.device;
          return <button className="mr-task" key={t.id} disabled={locked} aria-current={t===task} title={t.name} onClick={()=>open(t)}>
            <span>{shortName(t.name)}</span>
            <small><Glyph name={first==="phone"?"Smartphone":first==="ipad"?"Tablet":"Laptop"}/>{first?deviceNames[first]:"Đã ẩn"} - {t.files.length} bản</small>
            {t.status==="ok" && <Glyph name="Check"/>}
          </button>;
        })}
      </div>;
    })}
    {!shown.length && <p className="mr-empty">{loading?"Đang tải…":error?"Chưa tải được danh sách.":query?"Không tìm thấy việc.":"Chưa có việc trong mục này."}</p>}
  </aside>;
  return <section ref={root} className="mockup-review" aria-label="Duyệt mockup">
    {!phone && <header className="mr-head">
      <strong>Duyệt mockup</strong>
      {task && <><span>/</span><span>{getGroup(task)}</span><span>/</span><b title={task.name}>{shortName(task.name)}</b>{file && <Status task={task} file={file}/>}</>}
      <label className="mr-device"><Glyph name={file?.device==="phone"?"Smartphone":file?.device==="ipad"?"Tablet":"Laptop"}/>
        {deviceNames[device==="all" && file ? file.device : device]}<Glyph name="ChevronDown"/>
        <select aria-label="Thiết bị" value={device} disabled={locked} onChange={e=>setDevice(e.target.value as typeof device)}>
          {devices.map(d=><option key={d} value={d}>{deviceNames[d]}</option>)}
        </select>
      </label>{more}
    </header>}
    {phone && task && <header className="mr-phone-head">
      <button className="mr-icon" disabled={locked} onClick={()=>open()} aria-label="Về danh sách"><Glyph name="ChevronLeft"/></button>
      <div><strong>{shortName(task.name)}</strong><span>{getGroup(task)}{date && " - "+date}</span></div>
      {more}
    </header>}
    {error && <div className="mr-error" role="alert">{error}<button disabled={locked} onClick={()=>setReload(x=>x+1)}>Thử lại</button></div>}
    {notice && <div role="status" className="mr-note">{notice} <button className="mr-undo" onClick={()=>undoAction.current?undoAction.current():setNotice("")}>{undoAction.current?"Hoàn tác":"Đóng"}</button></div>}
    <div className="mr-mid">
      {(!phone || !task) && queue}
      {task && (file ? <>
        <MockupPreview task={task} files={matching} file={file} chosen={!!draft.choice && file===pair[choices.indexOf(draft.choice)]}
          locked={locked} zoom={zoom} toggleZoom={()=>setZoom(z=>!z)} select={select} move={move}/>
        {!collapsed || phone ? <MockupReply key={task.id + ":" + reload} task={task} file={file} draft={draft} writable={writable} lock={setBusy} locked={locked}
          update={next=>setDrafts(prev=>({...prev,[task.id]:next}))} replace={replaceTask} hide={hide} toggleApproval={toggleApproval} forge={()=>setTool("forge")} collapse={()=>setCollapsed(true)}/> :
          <button className="mr-icon" aria-label="Mở phần trả lời" onClick={()=>setCollapsed(false)}><Glyph name="PanelRightOpen"/></button>}
      </> : <div className="mr-empty">Không có file hiển thị. {device!=="all" ? <button onClick={()=>setDevice("all")}>Xem mọi thiết bị</button> : <button onClick={()=>setTool("more")}>Xem file đã ẩn</button>}</div>)}
    </div>
    {tool && task && <MockupTools mode={tool} task={task} file={file} writable={writable} close={()=>setTool(undefined)} mutate={mutate}/>}
  </section>;
}
