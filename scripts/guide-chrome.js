/**
 * Shared guide header/footer chrome for NexusCompress (photo desk).
 * Expanded into every public/guides/*.html by scripts/patch-guides.js.
 */

function headerHtml({ isAr, langHref, homeHref, arHreflang = 'ar-AE' }) {
    let langFull = '';
    let langShort = '';
    if (langHref) {
        langFull = isAr
            ? `<a href="${langHref}" class="site-header__lang site-header__lang--full lang-to-en" hreflang="en" lang="en">English</a>`
            : `<a href="${langHref}" class="site-header__lang site-header__lang--full lang-to-ar" hreflang="${arHreflang}" lang="ar">العربية</a>`;
        langShort = isAr
            ? `<a href="${langHref}" class="site-header__lang site-header__lang--short lang-to-en" hreflang="en" lang="en" aria-label="English">EN</a>`
            : `<a href="${langHref}" class="site-header__lang site-header__lang--short lang-to-ar" hreflang="${arHreflang}" lang="ar" aria-label="العربية">ع</a>`;
    }
    const home = homeHref;
    const toolsPrefix = isAr ? '/ar/tools' : '/tools';
    const compressHref = isAr ? '/ar/' : '/';

    return `    <header class="site-header">
        <div class="site-header__inner">
            <a href="${home}" class="site-logo" data-locale-home>
                <svg class="brand-mark" width="16" height="20" viewBox="0 0 16 20" aria-hidden="true" focusable="false">
                    <rect class="brand-mark__frame" x="1" y="1" width="14" height="18" fill="none" stroke-width="1.5"/>
                    <line class="brand-mark__guide" x1="3" y1="5" x2="13" y2="5" stroke-width="1.5"/>
                    <line class="brand-mark__guide" x1="3" y1="15" x2="13" y2="15" stroke-width="1.5"/>
                </svg>
                <span class="site-logo-name">NexusCompress</span>
            </a>

            <nav class="site-header__nav" aria-label="Primary">
                <a class="site-header__link" href="${toolsPrefix}/photo-checker/">${isAr ? 'فاحص الصور' : 'Photo checker'}</a>
                <a class="site-header__link" href="${toolsPrefix}/passport-photo/">${isAr ? 'صانع صور الهوية' : 'ID photo maker'}</a>
                <a class="site-header__link" href="${compressHref}">${isAr ? 'الضاغط' : 'Compressor'}</a>
                <div class="tools-menu" data-tools-menu>
                    <button type="button" id="tools-menu-btn" class="site-header__menu-btn" aria-expanded="false" aria-controls="tools-menu-panel">${isAr ? 'كل الأدوات' : 'All tools'}</button>
                    <div id="tools-menu-panel" class="tools-menu__panel" role="menu" hidden>
                        <p class="tools-menu__group-label">${isAr ? 'صور' : 'Images'}</p>
                        <a role="menuitem" href="${compressHref}">${isAr ? 'ضاغط الصور' : 'Image compressor'}</a>
                        <a role="menuitem" href="${toolsPrefix}/heic-converter/">${isAr ? 'محوّل HEIC' : 'HEIC to JPEG'}</a>
                        <a role="menuitem" href="${toolsPrefix}/format-converter/">${isAr ? 'محوّل الصيغ' : 'Format converter'}</a>
                        <a role="menuitem" href="${toolsPrefix}/image-cropper/">${isAr ? 'مقص الصور' : 'Image cropper'}</a>
                        <a role="menuitem" href="${toolsPrefix}/remove-background/">${isAr ? 'إزالة الخلفية' : 'Remove background'}</a>
                        <a role="menuitem" href="${toolsPrefix}/ai-upscaler/">${isAr ? 'تكبير بالذكاء الاصطناعي' : 'AI upscaler'}</a>
                        <a role="menuitem" href="${toolsPrefix}/collage-maker/">${isAr ? 'صانع الكولاج' : 'Collage maker'}</a>
                        <a role="menuitem" href="${toolsPrefix}/svg-optimizer/">${isAr ? 'تحسين SVG' : 'SVG optimizer'}</a>
                        <p class="tools-menu__group-label">${isAr ? 'صور الهوية' : 'ID photos'}</p>
                        <a role="menuitem" href="${toolsPrefix}/photo-checker/">${isAr ? 'فاحص الصور' : 'Photo checker'}</a>
                        <a role="menuitem" href="${toolsPrefix}/passport-photo/">${isAr ? 'صانع صور الهوية' : 'ID photo maker'}</a>
                        <p class="tools-menu__group-label">PDF</p>
                        <a role="menuitem" href="${toolsPrefix}/images-to-pdf/">${isAr ? 'صور إلى PDF' : 'Images to PDF'}</a>
                        <a role="menuitem" href="${toolsPrefix}/pdf-merge/">${isAr ? 'دمج وتقسيم PDF' : 'Merge and split PDF'}</a>
                        <p class="tools-menu__group-label">${isAr ? 'الخصوصية' : 'Privacy'}</p>
                        <a role="menuitem" href="${toolsPrefix}/document-redactor/">${isAr ? 'تعتيم المستندات' : 'Hide ID numbers in documents'}</a>
                    </div>
                </div>
            </nav>

            <div class="site-header__mobile">
                <div class="tools-menu tools-menu--mobile" data-tools-menu>
                    <button type="button" id="tools-menu-btn-mobile" class="site-header__menu-btn" aria-expanded="false" aria-controls="tools-menu-panel-mobile">${isAr ? 'الأدوات' : 'Tools'}</button>
                    <div id="tools-menu-panel-mobile" class="tools-menu__panel" role="menu" hidden>
                        <p class="tools-menu__group-label">${isAr ? 'صور' : 'Images'}</p>
                        <a role="menuitem" href="${compressHref}">${isAr ? 'ضاغط الصور' : 'Image compressor'}</a>
                        <a role="menuitem" href="${toolsPrefix}/heic-converter/">${isAr ? 'محوّل HEIC' : 'HEIC to JPEG'}</a>
                        <a role="menuitem" href="${toolsPrefix}/format-converter/">${isAr ? 'محوّل الصيغ' : 'Format converter'}</a>
                        <a role="menuitem" href="${toolsPrefix}/image-cropper/">${isAr ? 'مقص الصور' : 'Image cropper'}</a>
                        <a role="menuitem" href="${toolsPrefix}/remove-background/">${isAr ? 'إزالة الخلفية' : 'Remove background'}</a>
                        <a role="menuitem" href="${toolsPrefix}/ai-upscaler/">${isAr ? 'تكبير بالذكاء الاصطناعي' : 'AI upscaler'}</a>
                        <a role="menuitem" href="${toolsPrefix}/collage-maker/">${isAr ? 'صانع الكولاج' : 'Collage maker'}</a>
                        <a role="menuitem" href="${toolsPrefix}/svg-optimizer/">${isAr ? 'تحسين SVG' : 'SVG optimizer'}</a>
                        <p class="tools-menu__group-label">${isAr ? 'صور الهوية' : 'ID photos'}</p>
                        <a role="menuitem" href="${toolsPrefix}/photo-checker/">${isAr ? 'فاحص الصور' : 'Photo checker'}</a>
                        <a role="menuitem" href="${toolsPrefix}/passport-photo/">${isAr ? 'صانع صور الهوية' : 'ID photo maker'}</a>
                        <p class="tools-menu__group-label">PDF</p>
                        <a role="menuitem" href="${toolsPrefix}/images-to-pdf/">${isAr ? 'صور إلى PDF' : 'Images to PDF'}</a>
                        <a role="menuitem" href="${toolsPrefix}/pdf-merge/">${isAr ? 'دمج وتقسيم PDF' : 'Merge and split PDF'}</a>
                        <p class="tools-menu__group-label">${isAr ? 'الخصوصية' : 'Privacy'}</p>
                        <a role="menuitem" href="${toolsPrefix}/document-redactor/">${isAr ? 'تعتيم المستندات' : 'Hide ID numbers in documents'}</a>
                    </div>
                </div>
            </div>

            <div class="site-header__actions">
                ${langFull}
                ${langShort}
                <button type="button" id="theme-toggle" class="theme-toggle-btn btn-ghost" aria-label="${isAr ? 'التبديل إلى الوضع الداكن' : 'Switch to dark theme'}" aria-pressed="false" title="${isAr ? 'التبديل إلى الوضع الداكن' : 'Switch to dark theme'}">
                    <svg class="theme-icon theme-icon-sun icon is-hidden" aria-hidden="true"><use href="/icons/sprite.svg#sun"></use></svg>
                    <svg class="theme-icon theme-icon-moon icon" aria-hidden="true"><use href="/icons/sprite.svg#moon"></use></svg>
                </button>
            </div>
        </div>
    </header>`;
}

function footerHtml({ isAr }) {
    return `    <footer class="site-footer site-compliance-footer max-width-wrap" id="site-compliance-footer">
        <p>© <span id="footer-year"></span> NexusCompress</p>
        <nav class="site-compliance-nav" aria-label="${isAr ? 'قانوني ودعم' : 'Legal and support'}">
            <a href="/guides/">${isAr ? 'الأدلة' : 'Guides'}</a>
            <a href="${isAr ? '/ar/' : '/'}">${isAr ? 'الضاغط' : 'Compressor'}</a>
            <a href="/about">${isAr ? 'حول' : 'About'}</a>
            <a href="/docs">${isAr ? 'التوثيق' : 'Docs'}</a>
            <a href="/privacy">${isAr ? 'الخصوصية' : 'Privacy Policy'}</a>
            <a href="/terms">${isAr ? 'الشروط' : 'Terms of Service'}</a>
            <a href="/contact">${isAr ? 'اتصل بنا' : 'Contact Support'}</a>
        </nav>
    </footer>`;
}

module.exports = { headerHtml, footerHtml };
