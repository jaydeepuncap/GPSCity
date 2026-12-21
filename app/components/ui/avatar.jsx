import React from 'react';
import PropTypes from 'prop-types';

/**
 * Wrapper around Polaris <s-avatar> — a round image, or initials on a
 * color Polaris picks from them (so the same initials keep their color).
 */
const Avatar = ({ initials, src, alt, size = 'base', ...rest }) => (
    <s-avatar initials={initials} src={src} alt={alt} size={size} {...rest} />
);

Avatar.propTypes = {
    initials: PropTypes.string,
    src: PropTypes.string,
    alt: PropTypes.string,
    size: PropTypes.oneOf(['small-200', 'small', 'base', 'large', 'large-200']),
};

export default Avatar;
