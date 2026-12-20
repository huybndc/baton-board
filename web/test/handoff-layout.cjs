const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
(async()=>{
 const base=process.env.BATON_UI_TEST_URL;
 assert(base && ['127.0.0.1','localhost'].includes(new URL(base).hostname) && !['6856','34567',''].includes(new URL(base).port),'Chỉ chạy trên app thử');
 const browser=await chromium.launch({headless:true});const rows=[];
 try {
  for(const theme of ['dark','light']){
   const context=await browser.newContext({viewport:{width:1280,height:720}});await context.addInitScript(theme=>localStorage.setItem('baton.theme',theme),theme);
   const page=await context.newPage();await page.goto(base);await page.waitForSelector('.ln-mail-preview .ln-handoff-note');
   const check=async selector=>{
    const result=await page.locator(selector).first().evaluate(el=>{
     const r=el.getBoundingClientRect(),css=getComputedStyle(el),ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
     const parse=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]};
     const layers=[];for(let p=el;p;p=p.parentElement){const c=parse(getComputedStyle(p).backgroundColor);layers.push(c);if(c[3]===255)break}
     let bg=[255,255,255];for(const c of layers.reverse())bg=bg.map((v,i)=>c[i]*c[3]/255+v*(1-c[3]/255));
     const lum=c=>c.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
     const a=lum(parse(css.color)),b=lum(bg),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
     return {text:el.textContent,font:parseFloat(css.fontSize),contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),inside:r.y>=0&&r.bottom<=innerHeight&&r.x>=0&&r.right<=innerWidth,unclipped:el.scrollWidth<=el.clientWidth+1,visible:!!hit&&(el.contains(hit)||hit.contains(el))};
    });
    assert(result.font>=13,JSON.stringify(result));assert(result.contrast>=4.5,JSON.stringify(result));assert(result.inside&&result.unclipped&&result.visible,JSON.stringify(result));rows.push({theme,...result});
   };
   await page.locator('.ln-mail-preview').click();await page.waitForSelector('.ln-mail-thread');await page.locator('.ln-overview').hover();await page.mouse.wheel(0,-1000);await check('.ln-mail-thread header .ln-handoff-note');
   await page.locator('.ln-sidebar .ln-side-sess:has(.ln-handoff-note)').click();await page.waitForSelector('.ln-handoff-banner');await check('.ln-handoff-banner');
   await context.close();
  }
  console.log(JSON.stringify({pass:true,rows},null,2));
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
