import { useEffect, useRef, useState } from "react";
import { fileLabel, reviewApi, type ReviewFile, type ReviewTask } from "../lib/mockups";
import { Glyph } from "./Glyph";

export type ToolMode = "more" | "forge";
interface Props {
  task: ReviewTask;
  file: ReviewFile | undefined;
  mode: ToolMode;
  writable: boolean;
  close: () => void;
  mutate: (path:string,body:unknown,message:string,remove?:boolean) => Promise<boolean>;
}
export function MockupTools({task,file,mode,writable,close,mutate}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [note,setNote] = useState("");
  const [scope,setScope] = useState("file");
  const [markdown,setMarkdown] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [copied,setCopied] = useState(false);
  const [offline,setOffline] = useState(false);
  const controller=useRef<AbortController | null>(null);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>{controller.current?.abort();el.close();};
  },[]);
  async function generate() {
    setBusy(true);
    setError("");
    const ac=controller.current=new AbortController();
    try {
      const res=await reviewApi<{markdown:string;provider:string}>("/forge",{
        method:"POST", body:{rawInput:note.trim(),projectContext:task.project,selectedSpecimens:[],format:"standard",angle:"direct"},signal:ac.signal,
      });
      if (!res.markdown?.trim()) throw new Error("Forge chưa trả về nội dung.");
      setMarkdown(res.markdown);
      setOffline(res.provider==="offline");
    } catch(e) {setError(e instanceof Error?e.message:"Không tạo được prompt.");}
    finally {setBusy(false);}
  }
  async function act(path:string, body:unknown, message:string, remove=false) {
    setBusy(true);
    if (await mutate(path,body,message,remove)) close();
    else setError("Chưa lưu được. Hãy tải lại danh sách và thử lại.");
    setBusy(false);
  }
  return <dialog ref={dialog} className="mr-dialog" onCancel={close} aria-labelledby="mr-caption">
    <header><strong id="mr-caption">{mode==="more"?"Tuỳ chọn xem và duyệt":"Sửa bằng Forge"}</strong>
      <button className="mr-icon" aria-label="Đóng" onClick={close}><Glyph name="X"/></button></header>
    <p>{task.name}{file?" - "+fileLabel(file.name):""}</p>
    {mode==="more" ? <>
      {file && <button disabled={!writable||busy} onClick={()=>act("/files/"+file.id+"/approve",{expectedName:file.name},file.approved?"Đã bỏ duyệt":"Đã duyệt",file.approved)}>
        <Glyph name={file.approved?"Undo2":"Check"}/>{file.approved?"Bỏ duyệt":"Duyệt file"}</button>}
      {file && <a href={"/api/mockups/files/"+file.id} target="_blank" rel="noopener noreferrer"><Glyph name="ArrowUpRight"/>Mở bản gốc</a>}
      {task.hiddenFiles?.map(f=><button key={f.id} disabled={!writable||busy} onClick={()=>act("/files/"+f.id+"/hidden",{hidden:false},"Đã hiện lại file")}>
        <Glyph name="Image"/>Hiện lại {fileLabel(f.name)}</button>)}
      {!task.done && <button disabled={!writable||busy} onClick={()=>act("/"+task.id+"/hidden",{hidden:!task.hidden},task.hidden?"Đã hiện việc":"Đã ẩn việc")}>
        <Glyph name={task.hidden?"Undo2":"EyeOff"}/>{task.hidden?"Hiện lại việc":"Ẩn việc"}</button>}
    </> : <>
      <label htmlFor="mr-forge-note">Bạn muốn sửa gì?</label>
      <textarea id="mr-forge-note" rows={4} value={note} maxLength={2000} disabled={busy}
        onChange={e=>{setNote(e.target.value);setMarkdown("");setCopied(false);}}/>
      <select value={scope} aria-label="Phạm vi yêu cầu" onChange={e=>setScope(e.target.value)}>
        <option value="file">File này</option><option value="task">Cả việc</option>
      </select>
      <button className="mr-primary" disabled={busy||!note.trim()||!writable} onClick={generate}>Tạo prompt</button>
      {markdown && <>{offline && <span>Đã tạo bằng mẫu có sẵn</span>}<pre>{markdown}</pre>
        <button onClick={()=>navigator.clipboard.writeText(markdown).then(()=>setCopied(true),()=>setError("Không chép được. Hãy chọn nội dung và sao chép."))}>
          {copied?"Đã chép":"Chép prompt"}</button></>}
      <button disabled={busy||!note.trim()||!writable} onClick={()=>act("/"+task.id+"/requests",{scope,text:note.trim(),fileName:scope==="file"?file?.name:undefined},"Đã lưu yêu cầu sửa")}>Lưu yêu cầu sửa</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
