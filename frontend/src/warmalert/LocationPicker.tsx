import {useEffect,useRef} from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type {ApproximateLocation} from './types';
export default function LocationPicker({location,onChange}:{location:ApproximateLocation|null;onChange:(point:ApproximateLocation)=>void}){
 const element=useRef<HTMLDivElement>(null),callback=useRef(onChange),map=useRef<L.Map|null>(null),marker=useRef<L.Marker|null>(null);callback.current=onChange;
 useEffect(()=>{if(!element.current)return;const m=L.map(element.current,{scrollWheelZoom:false}).setView(location?[location.lat,location.lng]:[23,78],location?12:5);map.current=m;
  const tiles=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'&copy; OpenStreetMap contributors',maxZoom:15}).addTo(m);
  const place=(point:L.LatLng)=>callback.current({lat:Math.round(point.lat*100)/100,lng:Math.round(point.lng*100)/100});m.on('click',e=>place(e.latlng));
  return()=>{tiles.off();m.remove();map.current=null;marker.current=null};
 },[]);
 useEffect(()=>{const m=map.current;if(!m)return;if(marker.current){marker.current.remove();marker.current=null}if(!location)return;
  marker.current=L.marker([location.lat,location.lng],{draggable:true,keyboard:true,icon:L.divIcon({className:'wa-map-marker',html:'<span aria-hidden="true"></span>',iconSize:[24,24],iconAnchor:[12,12]}),title:'Approximate assistance location. Drag to adjust.'}).addTo(m);
  marker.current.on('dragend',()=>{const p=marker.current!.getLatLng();callback.current({lat:Math.round(p.lat*100)/100,lng:Math.round(p.lng*100)/100})});m.setView([location.lat,location.lng],Math.max(m.getZoom(),11));
 },[location?.lat,location?.lng]);
 return <div ref={element} className="wa-location-map" role="region" aria-label="Select an approximate assistance location on the map"/>;
}
