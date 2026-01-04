var x = 1;
var y = 2;
var result = 0;

switch (x) {
    case 1:
        switch (y) {
            case 1:
                result = 11;
                break;
            case 2:
                result = 12;
                break;
            default:
                result = 10;
        }
        break;
    case 2:
        result = 20;
        break;
    default:
        result = 0;
}

result;