import {BarChart,Bar,CartesianGrid,XAxis,YAxis,Tooltip,Legend,ResponsiveContainer} from 'recharts';
import type {MetricDelta} from '../types/contracts';
import {groupDeltas} from './scenarios';
export default function ComparisonChart({metrics}:{metrics:MetricDelta[]}){return <>{groupDeltas(metrics).map(({unit,values})=><div className="ai-compare-chart" key={unit}><p>{unit.toLowerCase().replaceAll('_',' ')} · baseline versus hypothetical scenario</p><ResponsiveContainer width="100%" height={280}><BarChart data={values}><CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="metric" hide/><YAxis/><Tooltip/><Legend/><Bar dataKey="before" name="Baseline" fill="#94a3b8"/><Bar dataKey="after" name="Scenario" fill="#2563eb"/></BarChart></ResponsiveContainer></div>)}</>}
