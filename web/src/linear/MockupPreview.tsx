import { useEffect, useRef, useState } from "react";
import { fileLabel, statusNames, type ReviewFile, type ReviewTask } from "../lib/mockups";
import { Glyph } from "./Glyph";

function source(file: ReviewFile) {
  return "/api/mockups/files/" + file.id + "?v=" + file.mtimeMs;
}
function HtmlStage({ file }: {file: ReviewFile}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale,setScale] = useState(1);
  const [w,h] = file.device === "phone" ? [402,874] : file.device === "ipad" ? [834,1194] : [1280,720];
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const {width,height} = entry.contentRect;
      setScale(Math.min(width/w,height/h,1));
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [w,h]);
  return <div ref={ref} className="mr-html">
    <iframe sandbox="allow-scripts" referrerPolicy="no-referrer" src={source(file)} title={fileLabel(file.name)}
      style={{ width:w,height:h,transform:"translate(-50%,-50%) scale("+scale+")" }}/>
  </div>;
}

function Thumbnail({file}: {file:ReviewFile}) {
  const [fallback,setFallback] = useState(false);
  if (file.type === "html") return <span>HTML</span>;
  return <img alt="" loading="lazy" src={fallback ? source(file) : "/api/mockups/files/"+file.id+"/thumb?w=240&v="+file.mtimeMs}
    onError={() => setFallback(true)}/>;
}

export function MockupPreview({task,files,file,chosen,locked,zoom,toggleZoom,select,move}: {
  task:ReviewTask; files:ReviewFile[]; file:ReviewFile; chosen:boolean; locked:boolean; zoom:boolean;
  toggleZoom:()=>void; select:(id:string)=>void; move:(delta:number)=>void;
}) {
  const index = files.indexOf(file);
  const container = useRef<HTMLDivElement>(null);
  const [failed,setFailed] = useState("");
  const [natural,setNatural] = useState(false);
  const start = useRef<number | null>(null);
  useEffect(() => {
    setNatural(false);
    container.current?.querySelector(".mr-shot[aria-current=true]")?.scrollIntoView({block:"nearest", inline:"nearest"});
  }, [file.id,zoom]);
  const title = fileLabel(file.name);
  return <div className={"mr-preview" + (zoom ? " enlarged" : "")} ref={container}>
    <div className="mr-toolbar">
      <span className="mobile-only"><Status task={task} file={file}/></span>
      {zoom ? <div className="mr-zoom-title">
        <b title={title}>{title}</b>
        <span>{index+1} / {files.length}</span>
        {chosen && <span className="mr-chosen" role="img" aria-label="Bạn đã chọn">
          <Glyph name="Check"/><span className="desktop-only">Bạn đã chọn</span>
        </span>}
      </div> : <><b title={file.name}>{title}</b><span>{index+1} / {files.length}</span></>}
      <button className="mr-icon desktop-only" disabled={locked || files.length < 2} onClick={()=>move(-1)} aria-label="Ảnh trước"><Glyph name="ChevronLeft"/></button>
      <button className="mr-icon desktop-only" disabled={locked || files.length < 2} onClick={()=>move(1)} aria-label="Ảnh sau"><Glyph name="ChevronRight"/></button>
      <button className="mr-enlarge" disabled={locked} onClick={toggleZoom} aria-label={zoom?"Thu nhỏ":"Phóng to"}>
        <Glyph name={zoom?"Minimize2":"Maximize2"}/><span className="desktop-only">{zoom?"Thu nhỏ":"Phóng to"}</span>
      </button>
    </div>
    <div className={"mr-canvas"+(natural && zoom ? " actual" : "")}
      onTouchStart={e=>{start.current=e.touches.length===1?e.touches[0].clientX:null;}}
      onTouchEnd={e=>{
        if (start.current==null || locked || natural || (visualViewport?.scale ?? 1)>1) return;
        const dx=e.changedTouches[0].clientX-start.current;
        if (Math.abs(dx)>60) move(dx>0?-1:1);
        start.current=null;
      }}>
      {file.type==="html" ? <HtmlStage file={file} key={file.id}/> :
        failed === source(file) ? <span role="alert">Chưa tải được ảnh. <button onClick={()=>setFailed("")}>Thử lại</button></span> :
        <img key={file.id} src={source(file)} alt={title} onError={()=>setFailed(source(file))}
          onClick={()=>{ if (!locked) zoom?setNatural(!natural):toggleZoom(); }}/>
      }
    </div>
    {!zoom && <div className="mr-shots" aria-label="Các bản">
      {files.map(f=><button key={f.id} className="mr-shot" disabled={locked} aria-current={f===file} onClick={()=>select(f.id)} title={f.name}>
        <span className="mr-photo"><Thumbnail file={f}/></span>
        <span>{fileLabel(f.name)}</span>
      </button>)}
    </div>}
  </div>;
}

export function Status({task,file}: {task:ReviewTask;file:ReviewFile}) {
  const status=task.done?"done":file.approved?"ok":file.changeRequested?"change":task.status;
  return <span className="mr-mark" data-status={status}>{status==="ok" && <Glyph name="Check"/>}{statusNames[status]}</span>;
}
