import { Search } from 'lucide-react';
import './SearchField.css';

export default function SearchField({ placeholder, ...inputProps }) {
    return (
        <label className="bies-search-field">
            <Search size={20} aria-hidden="true" />
            <input type="search" placeholder={placeholder} aria-label={placeholder} {...inputProps} />
        </label>
    );
}
