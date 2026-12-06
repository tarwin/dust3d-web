// A stand-in for the small part of Qt that the desktop app's UV map and texture
// generator (application/sources/uv_map_generator.cc) uses, so that file compiles
// unmodified into the engine. Only what that file calls is here, with Qt's semantics
// for it:
//   QImage    Format_ARGB32 (0xAARRGGBB words, not premultiplied), fill, pixel access,
//             bits/bytesPerLine, scaled (fast: nearest; smooth: area average over
//             premultiplied colour), transformed (quarter turns), mirrored
//   QPainter  source-over drawImage/drawPixmap at (rounded) positions, fillRect
//   QColor    construction from components or "#RGB" / "#RRGGBB" / "#AARRGGBB"
// Anything else is deliberately missing, so new upstream use fails to compile rather
// than misbehaving.
#ifndef DUST3D_WEB_QTSHIM_H_
#define DUST3D_WEB_QTSHIM_H_

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#define QT_VERSION 0x060000
#define Q_OBJECT
#define signals public
#define slots
#define emit

typedef unsigned char uchar;
typedef std::ptrdiff_t qsizetype;
typedef std::uint64_t quint64;
typedef std::int64_t qint64;
typedef std::uint32_t quint32;
typedef double qreal;
typedef std::uint32_t QRgb;

inline int qRed(QRgb rgb) { return (rgb >> 16) & 0xff; }
inline int qGreen(QRgb rgb) { return (rgb >> 8) & 0xff; }
inline int qBlue(QRgb rgb) { return rgb & 0xff; }
inline int qAlpha(QRgb rgb) { return rgb >> 24; }
inline QRgb qRgba(int r, int g, int b, int a)
{
    return ((QRgb)(a & 0xff) << 24) | ((QRgb)(r & 0xff) << 16) | ((QRgb)(g & 0xff) << 8) | (QRgb)(b & 0xff);
}
inline QRgb qRgb(int r, int g, int b) { return qRgba(r, g, b, 255); }
inline int qGray(int r, int g, int b) { return (r * 11 + g * 16 + b * 5) / 32; }
inline int qGray(QRgb rgb) { return qGray(qRed(rgb), qGreen(rgb), qBlue(rgb)); }
inline int qRound(double d) { return d >= 0.0 ? int(d + 0.5) : int(d - 0.5); }

namespace Qt {
enum PenStyle { NoPen };
enum AspectRatioMode { IgnoreAspectRatio };
enum TransformationMode { FastTransformation, SmoothTransformation };
}

class QObject {
public:
    virtual ~QObject() = default;
};

class QString {
public:
    QString() = default;
    QString(const char* s)
        : m_string(s)
    {
    }
    static QString fromStdString(const std::string& s)
    {
        QString q;
        q.m_string = s;
        return q;
    }
    const std::string& toStdString() const { return m_string; }

private:
    std::string m_string;
};

class QByteArray {
public:
    QByteArray() = default;
    QByteArray(const char* data, int size)
        : m_bytes(data, data + std::max(0, size))
    {
    }
    const char* constData() const { return m_bytes.data(); }
    const char* data() const { return m_bytes.data(); }
    int size() const { return (int)m_bytes.size(); }
    bool isEmpty() const { return m_bytes.empty(); }

private:
    std::vector<char> m_bytes;
};

class QColor {
public:
    QColor() = default;
    QColor(int r, int g, int b, int a = 255)
        : m_valid(true)
        , m_r(clamp(r))
        , m_g(clamp(g))
        , m_b(clamp(b))
        , m_a(clamp(a))
    {
    }
    explicit QColor(const QString& name) { setNamedColor(name.toStdString()); }
    explicit QColor(const char* name) { setNamedColor(name); }

    bool isValid() const { return m_valid; }
    int red() const { return m_r; }
    int green() const { return m_g; }
    int blue() const { return m_b; }
    int alpha() const { return m_a; }
    double redF() const { return m_r / 255.0; }
    double greenF() const { return m_g / 255.0; }
    double blueF() const { return m_b / 255.0; }
    double alphaF() const { return m_a / 255.0; }
    void setRed(int v) { m_r = clamp(v); }
    void setGreen(int v) { m_g = clamp(v); }
    void setBlue(int v) { m_b = clamp(v); }
    void setAlpha(int v) { m_a = clamp(v); }
    QRgb rgba() const { return qRgba(m_r, m_g, m_b, m_a); }
    static QColor fromRgba(QRgb rgb) { return QColor(qRed(rgb), qGreen(rgb), qBlue(rgb), qAlpha(rgb)); }

private:
    bool m_valid = false;
    int m_r = 0, m_g = 0, m_b = 0, m_a = 255;

    static int clamp(int v) { return std::max(0, std::min(255, v)); }
    static int hex(const std::string& s, size_t at, size_t n) { return (int)std::strtoul(s.substr(at, n).c_str(), nullptr, 16); }

    void setNamedColor(const std::string& name)
    {
        m_valid = false;
        if (name.empty() || name[0] != '#') {
            if (name == "white")
                *this = QColor(255, 255, 255);
            else if (name == "black")
                *this = QColor(0, 0, 0);
            else if (name == "transparent")
                *this = QColor(0, 0, 0, 0);
            return;
        }
        for (size_t i = 1; i < name.size(); ++i)
            if (!std::isxdigit((unsigned char)name[i]))
                return;
        switch (name.size()) {
        case 4: // #RGB
            *this = QColor(hex(name, 1, 1) * 17, hex(name, 2, 1) * 17, hex(name, 3, 1) * 17);
            break;
        case 7: // #RRGGBB
            *this = QColor(hex(name, 1, 2), hex(name, 3, 2), hex(name, 5, 2));
            break;
        case 9: // #AARRGGBB
            *this = QColor(hex(name, 3, 2), hex(name, 5, 2), hex(name, 7, 2), hex(name, 1, 2));
            break;
        }
    }
};

class QSize {
public:
    QSize() = default;
    QSize(int w, int h)
        : m_w(w)
        , m_h(h)
    {
    }
    int width() const { return m_w; }
    int height() const { return m_h; }
    bool operator==(const QSize& o) const { return m_w == o.m_w && m_h == o.m_h; }
    bool operator!=(const QSize& o) const { return !(*this == o); }

private:
    int m_w = -1, m_h = -1;
};

class QPoint {
public:
    QPoint() = default;
    QPoint(int x, int y)
        : m_x(x)
        , m_y(y)
    {
    }
    int x() const { return m_x; }
    int y() const { return m_y; }

private:
    int m_x = 0, m_y = 0;
};

class QRect {
public:
    QRect() = default;
    QRect(int x, int y, int w, int h)
        : m_x(x)
        , m_y(y)
        , m_w(w)
        , m_h(h)
    {
    }
    int x() const { return m_x; }
    int y() const { return m_y; }
    int width() const { return m_w; }
    int height() const { return m_h; }
    QPoint center() const { return QPoint((m_x + (m_x + m_w - 1)) / 2, (m_y + (m_y + m_h - 1)) / 2); }

private:
    int m_x = 0, m_y = 0, m_w = 0, m_h = 0;
};

// Only quarter turns are supported (all the generator uses). Translation does not
// change QImage::transformed's result: Qt maps the transformed bounds back to the origin.
class QTransform {
public:
    QTransform& translate(double, double) { return *this; }
    QTransform& rotate(double degrees)
    {
        m_quarterTurns = (m_quarterTurns + (int)std::lround(degrees / 90.0)) & 3;
        return *this;
    }
    int quarterTurns() const { return m_quarterTurns; }

private:
    int m_quarterTurns = 0;
};

class QImage {
public:
    enum Format { Format_Invalid, Format_ARGB32 };

    QImage() = default;
    QImage(int width, int height, Format format)
        : m_width(std::max(0, width))
        , m_height(std::max(0, height))
        , m_format(format)
        , m_pixels((size_t)m_width * (size_t)m_height, 0)
    {
    }
    QImage(const QSize& size, Format format)
        : QImage(size.width(), size.height(), format)
    {
    }

    // Encoded PNG/JPEG: the engine decodes nothing itself. JS decodes images ahead of
    // time and registers the pixels under the encoded bytes (engine/src/imported.cc);
    // a null image when they were not registered.
    static QImage fromData(const uchar* data, int size, const char* format = nullptr);

    bool isNull() const { return m_pixels.empty(); }
    int width() const { return m_width; }
    int height() const { return m_height; }
    QSize size() const { return QSize(m_width, m_height); }
    QRect rect() const { return QRect(0, 0, m_width, m_height); }
    Format format() const { return m_format; }
    QImage convertToFormat(Format) const { return *this; }
    uchar* bits() { return reinterpret_cast<uchar*>(m_pixels.data()); }
    const uchar* bits() const { return reinterpret_cast<const uchar*>(m_pixels.data()); }
    const uchar* constBits() const { return bits(); }
    qsizetype bytesPerLine() const { return (qsizetype)m_width * 4; }

    void fill(const QColor& color) { std::fill(m_pixels.begin(), m_pixels.end(), color.rgba()); }
    QRgb pixel(int x, int y) const { return valid(x, y) ? m_pixels[index(x, y)] : 0; }
    QColor pixelColor(int x, int y) const { return QColor::fromRgba(pixel(x, y)); }
    void setPixel(int x, int y, QRgb rgb)
    {
        if (valid(x, y))
            m_pixels[index(x, y)] = rgb;
    }
    void setPixelColor(int x, int y, const QColor& color) { setPixel(x, y, color.rgba()); }

    QImage scaled(const QSize& size, Qt::AspectRatioMode = Qt::IgnoreAspectRatio,
        Qt::TransformationMode mode = Qt::FastTransformation) const
    {
        return scaled(size.width(), size.height(), Qt::IgnoreAspectRatio, mode);
    }
    QImage scaled(int width, int height, Qt::AspectRatioMode = Qt::IgnoreAspectRatio,
        Qt::TransformationMode mode = Qt::FastTransformation) const
    {
        QImage out(width, height, m_format);
        if (isNull() || out.isNull())
            return out;
        if (mode == Qt::FastTransformation) {
            for (int y = 0; y < height; ++y) {
                int sy = std::min(m_height - 1, (int)(((double)y + 0.5) * m_height / height));
                for (int x = 0; x < width; ++x) {
                    int sx = std::min(m_width - 1, (int)(((double)x + 0.5) * m_width / width));
                    out.m_pixels[out.index(x, y)] = m_pixels[index(sx, sy)];
                }
            }
            return out;
        }
        // Smooth: each output texel is the area-weighted average of the source texels
        // under it (premultiplied, so transparent texels do not bleed their colour).
        // Upscaling falls back to the nearest texel's neighbourhood of one.
        const double fx = (double)m_width / width;
        const double fy = (double)m_height / height;
        for (int y = 0; y < height; ++y) {
            const double y0 = y * fy, y1 = std::max(y0 + 1e-9, (y + 1) * fy);
            for (int x = 0; x < width; ++x) {
                const double x0 = x * fx, x1 = std::max(x0 + 1e-9, (x + 1) * fx);
                double r = 0, g = 0, b = 0, a = 0, weight = 0;
                for (int sy = (int)y0; sy < std::min(m_height, (int)std::ceil(y1)); ++sy) {
                    const double wy = std::min(y1, sy + 1.0) - std::max(y0, (double)sy);
                    if (wy <= 0)
                        continue;
                    for (int sx = (int)x0; sx < std::min(m_width, (int)std::ceil(x1)); ++sx) {
                        const double wx = std::min(x1, sx + 1.0) - std::max(x0, (double)sx);
                        if (wx <= 0)
                            continue;
                        const double w = wx * wy;
                        const QRgb p = m_pixels[index(sx, sy)];
                        const double pa = qAlpha(p) / 255.0;
                        r += qRed(p) * pa * w;
                        g += qGreen(p) * pa * w;
                        b += qBlue(p) * pa * w;
                        a += pa * w;
                        weight += w;
                    }
                }
                if (weight <= 0)
                    continue;
                if (a <= 0) {
                    out.m_pixels[out.index(x, y)] = 0;
                    continue;
                }
                out.m_pixels[out.index(x, y)] = qRgba((int)std::lround(r / a), (int)std::lround(g / a), (int)std::lround(b / a),
                    (int)std::lround(a / weight * 255.0));
            }
        }
        return out;
    }

    // Quarter turns: positive degrees turn clockwise on screen (y down), as in Qt.
    QImage transformed(const QTransform& matrix, Qt::TransformationMode = Qt::FastTransformation) const
    {
        const int turns = matrix.quarterTurns();
        if (turns == 0)
            return *this;
        const bool swap = turns & 1;
        QImage out(swap ? m_height : m_width, swap ? m_width : m_height, m_format);
        for (int y = 0; y < m_height; ++y) {
            for (int x = 0; x < m_width; ++x) {
                int dx = x, dy = y;
                switch (turns) {
                case 1: // (x, y) -> (-y, x), shifted into the image
                    dx = m_height - 1 - y;
                    dy = x;
                    break;
                case 2:
                    dx = m_width - 1 - x;
                    dy = m_height - 1 - y;
                    break;
                case 3: // (x, y) -> (y, -x)
                    dx = y;
                    dy = m_width - 1 - x;
                    break;
                }
                out.m_pixels[out.index(dx, dy)] = m_pixels[index(x, y)];
            }
        }
        return out;
    }

    QImage mirrored(bool horizontal = false, bool vertical = true) const
    {
        QImage out(m_width, m_height, m_format);
        for (int y = 0; y < m_height; ++y)
            for (int x = 0; x < m_width; ++x)
                out.m_pixels[out.index(horizontal ? m_width - 1 - x : x, vertical ? m_height - 1 - y : y)] = m_pixels[index(x, y)];
        return out;
    }

    // Source-over, for QPainter.
    void blend(int x, int y, QRgb src)
    {
        if (!valid(x, y))
            return;
        const int sa = qAlpha(src);
        if (sa == 255) {
            m_pixels[index(x, y)] = src;
            return;
        }
        if (sa == 0)
            return;
        const QRgb dst = m_pixels[index(x, y)];
        const double as = sa / 255.0, ad = qAlpha(dst) / 255.0;
        const double ao = as + ad * (1.0 - as);
        auto channel = [&](int s, int d) { return (int)std::lround((s * as + d * ad * (1.0 - as)) / ao); };
        m_pixels[index(x, y)] = qRgba(channel(qRed(src), qRed(dst)), channel(qGreen(src), qGreen(dst)),
            channel(qBlue(src), qBlue(dst)), (int)std::lround(ao * 255.0));
    }

private:
    int m_width = 0;
    int m_height = 0;
    Format m_format = Format_Invalid;
    std::vector<QRgb> m_pixels;

    bool valid(int x, int y) const { return x >= 0 && y >= 0 && x < m_width && y < m_height; }
    size_t index(int x, int y) const { return (size_t)y * (size_t)m_width + (size_t)x; }
};

// The generator only paints into pixmaps and draws them; an image serves.
class QPixmap : public QImage {
public:
    QPixmap() = default;
    QPixmap(int width, int height)
        : QImage(width, height, QImage::Format_ARGB32)
    {
    }
};

class QPainter {
public:
    enum RenderHint { Antialiasing = 1, SmoothPixmapTransform = 2, HighQualityAntialiasing = 4 };

    QPainter() = default;
    explicit QPainter(QImage* device)
        : m_device(device)
    {
    }
    bool begin(QImage* device)
    {
        m_device = device;
        return true;
    }
    bool end()
    {
        m_device = nullptr;
        return true;
    }
    void setRenderHint(RenderHint, bool = true) { }
    void setPen(Qt::PenStyle) { }

    // Untransformed blits land on whole pixels (Qt rounds the position).
    void drawImage(double x, double y, const QImage& image) { draw(qRound(x), qRound(y), image); }
    void drawImage(int x, int y, const QImage& image) { draw(x, y, image); }
    void drawPixmap(double x, double y, const QPixmap& pixmap) { draw(qRound(x), qRound(y), pixmap); }
    void drawPixmap(int x, int y, const QPixmap& pixmap) { draw(x, y, pixmap); }

    void fillRect(const QRect& rect, const QColor& color)
    {
        if (!m_device)
            return;
        const QRgb rgba = color.rgba();
        const int x0 = std::max(0, rect.x()), y0 = std::max(0, rect.y());
        const int x1 = std::min(m_device->width(), rect.x() + rect.width());
        const int y1 = std::min(m_device->height(), rect.y() + rect.height());
        for (int y = y0; y < y1; ++y)
            for (int x = x0; x < x1; ++x)
                m_device->blend(x, y, rgba);
    }

private:
    QImage* m_device = nullptr;

    void draw(int left, int top, const QImage& image)
    {
        if (!m_device)
            return;
        for (int y = 0; y < image.height(); ++y)
            for (int x = 0; x < image.width(); ++x)
                m_device->blend(left + x, top + y, image.pixel(x, y));
    }
};

#endif
