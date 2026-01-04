var c = 3;
var d = 2;

try {
    c = 4;
    throw "error";
} catch {
    c = 6;
}

c;
2;