var tainted = document.value;
var clean = 10;

var obj = {
    useExternal() {
        return tainted + 5;
    },
    useClean() {
        return clean + 5;
    }
};

var result1 = obj.useExternal();
var result2 = obj.useClean();

result1;
result2;
