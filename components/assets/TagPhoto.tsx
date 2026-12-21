"use client";
import {useEffect,useState} from "react";

type Reader={detect:(image:ImageBitmap)=>Promise<{rawValue:string}[]>};
type Detector={new(options:{formats:string[]}):Reader;getSupportedFormats:()=>Promise<string[]>};

/** Read a photo locally, after the user picks it. Leave the scan box usable on every device. */
export function TagPhoto({enter}:{enter:(value:string)=>void}) {
  const [reader,set]=useState<Reader>();
  const [note,report]=useState("");
  useEffect(()=>{
    const Detector=(window as Window & {BarcodeDetector?:Detector}).BarcodeDetector;
    if(!window.isSecureContext || !Detector || !window.createImageBitmap) return;
    let live=true;
    void Detector.getSupportedFormats().then(formats=>{
      if(live && formats.includes("qr_code")) set(new Detector({formats:["qr_code"]}));
    }).catch(()=>{});
    return ()=>{live=false;};
  },[]);
  if(!reader) return null;
  async function scan(file:File){
    try{
      const bitmap=await createImageBitmap(file);
      try{
        const codes=await reader!.detect(bitmap);
        const tag=codes[0]?.rawValue.trim();
        if(codes.length!==1 || !tag || tag.length>200) throw Error();
        enter(tag); report("Check the code before continuing.");
      }finally{bitmap.close();}
    }catch{report("No single QR code found. Type the tag or try another photo.");}
  }
  return <div><label className="ws-field">Take or choose a QR photo
    <input type="file" accept="image/*" capture="environment" onChange={e=>{
      const file=e.target.files?.[0];e.target.value="";
      if(file) void scan(file);
    }}/>
  </label><span role="status">{note}</span></div>;
}
