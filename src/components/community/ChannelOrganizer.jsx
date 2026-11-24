import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Folder, GripVertical } from 'lucide-react';
import ChannelIcon from './ChannelIcon';
import usePointerDrag from '../../hooks/usePointerDrag';

export default function ChannelOrganizer({ categories, rooms, onEdit, onMove, busy }) {
    const list = useRef(null);
    const pointer = useRef(null);
    const [drop, setDrop] = useState(null);
    const [choice, setChoice] = useState(null);

    function destination(id, kind, x, y) {
        const group = document.elementFromPoint(x,y)?.closest('[data-sort-group]');
        if (!group || !list.current?.contains(group)) return null;
        if (kind === 'categories') {
            if (group.dataset.sortGroup === id) return null;
            const header = group.querySelector('.chat-sort-heading').getBoundingClientRect();
            const beforeId = y < header.top + header.height/2 ? group.dataset.sortGroup : group.nextElementSibling?.dataset.sortGroup ?? null;
            if (beforeId === id) return null;
            return {beforeId};
        }
        const before = Array.from(group.querySelectorAll('[data-sort-room]')).find(row=>{
            const rect = row.getBoundingClientRect();
            return row.dataset.sortRoom !== id && y < rect.top + rect.height/2;
        });
        return {categoryId:group.dataset.sortGroup, beforeId:before?.dataset.sortRoom ?? null};
    }
    function showTarget({id,source,x,y}) {
        const next = destination(id,source.kind,x,y);
        setDrop(old=>old?.categoryId === next?.categoryId && old?.beforeId === next?.beforeId ? old : next);
    }
    function clearDrag() { pointer.current=null; setDrop(null); }
    const {dragging,startDrag,consumeDrag} = usePointerDrag({
        threshold:4, liftDelayMs:0,
        onDragMove: point=>{pointer.current=point; showTarget(point);},
        onDragEnd: ({id,source,x,y})=>{
            const target=destination(id,source.kind,x,y);
            clearDrag();
            if (target) onMove(source.kind,id,source.revision,target);
        },
        onDragCancel: clearDrag,
    });
    useEffect(()=>{
        if (!dragging) return;
        const sheet=list.current?.closest('.mod-sheet');
        let frame;
        function scroll() {
            const point=pointer.current;
            if (point && sheet) {
                const bounds=sheet.getBoundingClientRect();
                if (point.x>=bounds.left && point.x<=bounds.right && point.y>=bounds.top && point.y<=bounds.bottom) {
                    const edge=42;
                    const top=point.y-bounds.top, bottom=bounds.bottom-point.y;
                    const speed=top<edge ? -Math.ceil((edge-top)/4) : bottom<edge ? Math.ceil((edge-bottom)/4) : 0;
                    if (speed) {sheet.scrollTop+=speed; showTarget(point);}
                }
            }
            frame=requestAnimationFrame(scroll);
        }
        frame=requestAnimationFrame(scroll);
        return ()=>cancelAnimationFrame(frame);
    },[dragging]);

    function handle(item,kind) {
        const isCategory=kind==='categories';
        return <button type="button" className="chat-sort-grip" aria-label={'Move '+(isCategory?'category ':'')+item.name} disabled={busy}
            onPointerDown={e=>startDrag(e,item.id,{kind,revision:item.revision})} onClick={()=>{
                if (consumeDrag()) return;
                const siblings=isCategory ? categories : rooms.filter(r=>r.categoryId===item.categoryId);
                const index=siblings.findIndex(sibling=>sibling.id===item.id);
                setChoice({...item,kind,beforeId:siblings[index+1]?.id || ''});
            }}><GripVertical size={19}/></button>;
    }
    const movingCategory=choice?.kind==='categories';
    const options=movingCategory ? categories : rooms.filter(r=>r.categoryId===choice?.categoryId);
    if (choice) return <form className="chat-admin-form" onSubmit={async e=>{
        e.preventDefault();
        const target={beforeId:choice.beforeId || null};
        if (!movingCategory) target.categoryId=choice.categoryId;
        if (await onMove(choice.kind,choice.id,choice.revision,target)) setChoice(null);
    }}>
        <h3>Move {choice.name}</h3>
        {!movingCategory && <label>Category<select value={choice.categoryId} onChange={e=>setChoice({...choice, categoryId:e.target.value,beforeId:''})}>
            {categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>}
        <label>Position<select value={choice.beforeId} onChange={e=>setChoice({...choice,beforeId:e.target.value})}>
            <option value="">{movingCategory?'End of list':'End of category'}</option>
            {options.filter(r=>r.id!==choice.id).map(r=><option key={r.id} value={r.id}>Before {r.name}</option>)}
        </select></label>
        <div className="chat-form-actions"><button type="button" className="mod-button secondary" disabled={busy} onClick={()=>setChoice(null)}>Cancel</button>
            <button className="mod-button" disabled={busy}>Move {movingCategory?'category':'channel'}</button></div>
    </form>;
    const sortingCategories=dragging?.source.kind==='categories';
    return <div ref={list} className="chat-sort-list">{categories.map((category,i)=><section key={category.id} data-sort-group={category.id}
        className={sortingCategories && drop?.beforeId===category.id ? 'chat-sort-before' :
            drop?.beforeId===null && (sortingCategories ? i===categories.length-1 : drop.categoryId===category.id) ? 'chat-sort-end' : ''}>
        <div className={'chat-sort-row chat-sort-heading'+(sortingCategories && dragging.id===category.id?' moving':'')}>
            <button className="chat-manage-entry" type="button" disabled={busy} onClick={()=>onEdit('categories',category)}><Folder size={17}/><span>{category.name}</span><ChevronRight size={16}/></button>
            {handle(category,'categories')}
        </div>
        {rooms.filter(r=>r.categoryId===category.id).map(room=><div key={room.id} data-sort-room={room.id}
            className={'chat-sort-row'+(!sortingCategories && dragging?.id===room.id?' moving':'')+(!sortingCategories && drop?.beforeId===room.id?' insert-before':'')}>
            <button className="chat-manage-entry" type="button" disabled={busy} onClick={()=>onEdit('channels',room)}>
                <ChannelIcon room={room} size={17}/><span>{room.name}</span>
            </button>
            {handle(room,'channels')}
        </div>)}
    </section>)}</div>;
}
