import {useEffect,useRef} from 'react';
import type {Emergency} from './types';
import 'leaflet/dist/leaflet.css';

export default function EmergencyMap({emergency}:{emergency:Emergency}){
  const element=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    let disposed=false,remove=()=>{};
    void import('leaflet').then(L=>{
      if(disposed||!element.current)return;
      const map=L.map(element.current,{scrollWheelZoom:false}).setView([emergency.location.lat,emergency.location.lng],13);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'&copy; OpenStreetMap contributors'}).addTo(map);
      const icon=L.divIcon({className:'emergency-map-marker',html:'<span aria-hidden="true">!</span>',iconSize:[30,36],iconAnchor:[15,36]});
      const popup=document.createElement('span');popup.textContent=emergency.shelterName+' — Emergency SOS';
      L.marker([emergency.location.lat,emergency.location.lng],{icon,alt:emergency.shelterName+' emergency location'}).addTo(map).bindPopup(popup);
      const observer=new ResizeObserver(()=>map.invalidateSize());observer.observe(element.current);
      remove=()=>{observer.disconnect();map.remove()};
    }).catch(()=>{if(element.current)element.current.textContent='Map is unavailable. Use the recorded shelter location shown above.'});
    return()=>{disposed=true;remove()};
  },[emergency.id,emergency.location.lat,emergency.location.lng]);
  return <div ref={element} className="emergency-map" role="region" aria-label={'Emergency location: '+emergency.shelterName}/>;
}
