import { Component, createRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { saveSwipePreview, clearSwipePreviews } from '../utils/swipeMotion';

// React still has the outgoing DOM here, including its original scroll position.
class PageSurface extends Component {
    ref = createRef();
    getSnapshotBeforeUpdate(previous) {
        if (previous.visit.key === this.props.visit.key) return null;
        const el = this.ref.current;
        if (this.props.home || this.props.visit.state?.sectionEntry) clearSwipePreviews(el);
        else if (this.props.action === 'PUSH') saveSwipePreview(el, previous.index, previous.visit.pathname);
        return null;
    }
    componentDidUpdate() {}
    render() { return <div className="app-content" ref={this.ref}>{this.props.children}</div>; }
}

export default function SwipeContent({ children }) {
    const visit = useLocation();
    const action = useNavigationType();
    return <PageSurface visit={visit} action={action} index={window.history.state?.idx}
        home={visit.pathname.split('/').filter(Boolean).length <= 1 && !visit.search}>{children}</PageSurface>;
}
